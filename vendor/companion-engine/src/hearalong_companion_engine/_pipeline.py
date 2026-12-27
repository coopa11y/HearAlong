"""Core pipeline — orchestrates the full sync workflow."""

from __future__ import annotations

import logging
from contextlib import ExitStack
from pathlib import Path
from typing import TYPE_CHECKING

from hearalong_companion_engine.align.assessment import Assessment, verify_plan
from hearalong_companion_engine.align.evidence import assess_sources
from hearalong_companion_engine.align.strategy import TimingPlan, plan_timing
from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.features.analysis_pair import Sources, analyze_sources, select_sources
from hearalong_companion_engine.media.output import OutputPublicationError, validate_output_path
from hearalong_companion_engine.models import FingerprintSpan, SyncReport
from hearalong_companion_engine.utils.tempdir import WorkDir

if TYPE_CHECKING:
    from hearalong_companion_engine.compute import CorrelationBackend

log = logging.getLogger("hearalong_companion_engine")


def run_pipeline(
    *,
    video_path: Path,
    ad_path: Path,
    output_path: Path | None,
    config: SyncConfig,
    report_path: Path | None = None,
    debug_dir: Path | None = None,
    keep_temp: bool = False,
    mux: bool = True,
) -> SyncReport:
    """Analyze a primary and companion stream and optionally publish synced media."""
    from hearalong_companion_engine.compute import CorrelationBackend
    from hearalong_companion_engine.hardware import effective_thread_count, thread_budget
    from hearalong_companion_engine.report.json_report import print_summary

    _preflight(video_path, ad_path, output_path, report_path, debug_dir, mux)
    with ExitStack() as resources:
        workdir = WorkDir(root=debug_dir)
        if not keep_temp:
            resources.callback(workdir.cleanup)
        debug = workdir if debug_dir else None
        threads = effective_thread_count(config.threads)
        resources.enter_context(thread_budget(threads))
        compute = CorrelationBackend(config.device)
        resources.callback(compute.close)
        log.info("Per-process CPU budget: %d threads", threads)

        sources = select_sources(video_path, ad_path, config)
        pair = analyze_sources(sources, config, threads, debug)
        evidence = assess_sources(pair, config, sources.expected_duration)
        plan = plan_timing(pair, evidence, config, compute, threads)
        # Drop analysis samples before decoding multichannel audio. Keep only
        # the small feature bundles when the user explicitly requested plots.
        plots = None
        if debug:
            from hearalong_companion_engine.report.plots import plots_available

            if plots_available():
                plots = (pair.vid_feat, pair.ad_feat)
            else:
                log.warning(
                    "Skipping PNG plots. WAV, CSV and JSON diagnostics are still available. "
                    "For plots, install the engine's plots extra with Pillow 13.1 or newer."
                )
        del pair
        assessment = verify_plan(plan, config)

        final_output = None
        publication_error = None
        if (mux or debug) and evidence.identity_check.get("status") != "fail":
            try:
                final_output = _render(sources, plan, config, threads, debug, output_path if mux else None)
            except OutputPublicationError as exc:
                publication_error = exc
                final_output = str(exc.local_path)
                assessment.warnings.append(str(exc))

        report = _report(plan, assessment, compute, config, final_output)
        _save_report(report, report_path, publication_error)
        if plots:
            from hearalong_companion_engine.report.plots import plot_anchors, plot_features

            plot_features(*plots, workdir.subdir("plots"))
            plot_anchors(plan.anchors, plan.segments, workdir.subdir("plots"))
        print_summary(report, threshold=config.confidence_threshold)
        return report


def _preflight(video_path, ad_path, output_path, report_path, debug_dir, mux) -> None:
    """Protect inputs and distinct artifacts before any media reads."""
    if mux and output_path is not None:
        validate_output_path(output_path, [video_path, ad_path])
    if report_path is not None:
        protected = [video_path, ad_path]
        if output_path is not None:
            protected.append(output_path)
        validate_output_path(report_path, protected)
    if debug_dir is not None:
        protected = [p for p in (video_path, ad_path, output_path, report_path) if p is not None]
        for name in (
            "video_audio.wav",
            "ad_audio.wav",
            "ad_audio_hq.wav",
            "synced_ad.wav",
            "video_rms.csv",
            "video_onset.csv",
            "ad_rms.csv",
            "ad_onset.csv",
            "plots/rms_comparison.png",
            "plots/onset_comparison.png",
            "plots/anchors.png",
            "plots/segments.png",
        ):
            validate_output_path(debug_dir / name, protected)


def _render(
    sources: Sources,
    plan: TimingPlan,
    config: SyncConfig,
    threads: int,
    debug: WorkDir | None,
    output_path: Path | None,
) -> str | None:
    from hearalong_companion_engine.media.extract import decode_audio
    from hearalong_companion_engine.media.mux import mux_ad_track
    from hearalong_companion_engine.rebuild.export import export_wav
    from hearalong_companion_engine.rebuild.stitch import stitch_segments

    hq_sr = sources.sample_rate
    log.info("Step 9/12: Rebuilding synced AD track (HQ)")
    y_ad_hq = decode_audio(
        sources.companion.info,
        stream_index=sources.companion.index,
        sr=hq_sr,
        mono=False,
        speed_ratio=plan.evidence.speed_stretch,
        sample_fmt="f32",
        threads=threads,
    )
    if debug:
        export_wav(y_ad_hq, hq_sr, debug.child("ad_audio_hq.wav"), subtype="FLOAT")

    if plan.mode == "warp" and plan.warp_fns is not None:
        from hearalong_companion_engine.rebuild.warp_render import render_from_warp

        synced_y = render_from_warp(
            y_ad_hq,
            hq_sr,
            plan.warp_fns,
            plan.warp_segment_ranges,
            plan.video_duration,
            crossfade_ms=config.crossfade_ms,
        )
    else:
        synced_y = stitch_segments(
            y_ad_hq,
            hq_sr,
            plan.segments,
            plan.video_duration,
            crossfade_ms=config.crossfade_ms,
        )
    del y_ad_hq

    if debug:
        log.info("Step 10/12: Exporting debug WAV")
        export_wav(synced_y, hq_sr, debug.child("synced_ad.wav"))
    if output_path is None or synced_y is None:
        return None
    log.info("Step 10–11/12: Encoding & muxing final MKV")
    mux_ad_track(
        sources.video.path,
        synced_y,
        hq_sr,
        output_path,
        codec=config.output_codec,
        bitrate=config.output_bitrate,
        language=config.ad_language,
        title=config.ad_title,
        n_existing_audio=len(sources.video.info.audio_streams),
        original_audio=sources.original_audio,
        threads=threads,
    )
    return str(output_path)


def _report(
    plan: TimingPlan, assessment: Assessment, compute: CorrelationBackend, config: SyncConfig, final_output: str | None
) -> SyncReport:
    log.info("Step 12/12: Generating report")
    fp = plan.evidence.fp
    return SyncReport(
        mode=plan.mode,
        confidence=assessment.confidence,
        compute_requested=compute.requested_backend,
        compute_backend=compute.active_backend,
        compute_device=compute.device_name,
        compute_fallback_reason=compute.fallback_reason,
        gpu_correlations=compute.gpu_calls,
        cpu_correlations=compute.cpu_calls,
        offset_adjust=config.offset_adjust,
        global_offset=plan.global_offset,
        drift_ppm=plan.drift_ppm,
        anchors=plan.anchors,
        segments=plan.segments,
        warnings=assessment.warnings,
        output_path=final_output,
        warp_path=plan.warp_path,
        fingerprint_spans=[
            FingerprintSpan(
                ad_start=s.ad_start,
                ad_end=s.ad_end,
                offset=s.offset,
                matches=s.matches,
            )
            for s in (fp.spans if fp is not None else [])
        ],
        fingerprint_unmatched=list(fp.unmatched) if fp is not None else [],
        speed_stretch=plan.evidence.speed_stretch,
        fp_anchor_windows=plan.fp_anchor_windows,
        fp_residual_p50_ms=assessment.median_ms,
        fp_residual_p95_ms=assessment.p95_ms,
        timing_debug=plan.timing_debug,
        identity_check=plan.evidence.identity_check,
    )


def _save_report(
    report: SyncReport, report_path: Path | None, publication_error: OutputPublicationError | None
) -> None:
    """Keep publication failure primary if the requested report path also fails."""
    from hearalong_companion_engine.report.json_report import write_report

    if publication_error is not None:
        recovery_report = publication_error.local_path.with_suffix(".report.json")
        try:
            write_report(report, recovery_report)
            log.warning("Recovery report saved to %s", recovery_report)
        except OSError as exc:
            log.warning(
                "Could not save recovery report: %s. Completed media remains at %s", exc, publication_error.local_path
            )
    if report_path:
        try:
            write_report(report, report_path)
        except OSError:
            if publication_error is None:
                raise
            log.warning("Requested report path unavailable; use recovery report at %s", recovery_report)

    if publication_error is not None:
        raise publication_error
