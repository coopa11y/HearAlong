"""Use a warp when global timing cannot represent local edits."""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING

from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.features.analysis_pair import AnalysisPair
from hearalong_companion_engine.models import Anchor
from hearalong_companion_engine.utils.progress import Progress

if TYPE_CHECKING:
    from hearalong_companion_engine.align.strategy import TimingPlan
    from hearalong_companion_engine.compute import CorrelationBackend

log = logging.getLogger("hearalong_companion_engine")


def _window_hints(plan: TimingPlan, config: SyncConfig, offset_windows: list[float]):
    fp, global_offset = plan.evidence.fp, plan.global_offset
    # Per-window offset hints: fingerprint spans give each window its
    # own expected offset, so the search radius only has to cover
    # local uncertainty, not the size of the edits.
    fp_hint_fn = None
    if fp is not None and fp.strong:
        fallback_offset = global_offset or 0.0

        def fp_hint_fn(t: float) -> float:
            o = fp.offset_at(t)
            return fallback_offset if o is None else o

    # Size the search radius so real edits stay inside it.  With
    # fingerprint hints the radius only covers span-boundary slop;
    # otherwise it must reach the largest plausible shift: the
    # video/AD duration gap and the measured offset scatter.
    if config.warp_search_radius is not None:
        search_radius = config.warp_search_radius
    elif fp_hint_fn is not None:
        max_jump = max(
            (abs(b.offset - a.offset) for a, b in zip(fp.spans, fp.spans[1:])),
            default=0.0,
        )
        search_radius = max(30.0, min(90.0, max_jump + 15.0))
    else:
        duration_gap = abs(plan.video_duration - plan.ad_duration)
        offset_spread = (max(offset_windows) - min(offset_windows)) if offset_windows else 0.0
        search_radius = min(240.0, max(30.0, duration_gap + 45.0, offset_spread + 45.0))
    return fp_hint_fn, search_radius


def _augment(lattice, plan: TimingPlan, config: SyncConfig) -> int:
    fp = plan.evidence.fp
    # ── Fingerprint anchoring: when correlation starves (different
    # mixes of the same material) but landmark evidence is strong,
    # the matches themselves become window anchors.
    windows_with_candidates = sum(1 for w in lattice if w.candidates)
    coverage = windows_with_candidates / max(1, len(lattice))
    if config.fp_anchor and fp is not None and fp.strong:
        from hearalong_companion_engine.align.candidate_lattice import augment_lattice_with_fingerprint

        log.info(
            "Correlation coverage %.0f%% — checking local fingerprint fallback",
            100.0 * coverage,
        )
        plan.fp_anchor_windows = augment_lattice_with_fingerprint(
            lattice,
            fp,
            only_weak=coverage >= config.fp_anchor_min_coverage,
        )
        if plan.fp_anchor_windows:
            windows_with_candidates = sum(1 for w in lattice if w.candidates)
            plan.evidence.warnings.append(
                f"Alignment anchored on fingerprint landmarks in {plan.fp_anchor_windows} "
                f"windows (correlation coverage was {coverage:.0%} — differing "
                "soundtrack mixes)"
            )
    return windows_with_candidates


def _fit(lattice, pair: AnalysisPair, plan: TimingPlan, config: SyncConfig, fp_hint_fn) -> None:
    from hearalong_companion_engine.align.refine import refine_warp_boundaries
    from hearalong_companion_engine.align.warp_decode import decode_warp_path
    from hearalong_companion_engine.align.warp_fit import fit_warp_function

    fp, timing_debug = plan.evidence.fp, plan.timing_debug
    log.info("Step 8/12: Decoding optimal warp path")
    warp_points, warp_cost = decode_warp_path(
        lattice,
        lambda_jump=config.warp_lambda_jump,
        lambda_curve=config.warp_lambda_curve,
        lambda_speech=config.warp_lambda_speech,
        drift_hint_ppm=plan.drift_ppm,
        offset_hint=plan.global_offset,
        offset_hint_fn=fp_hint_fn,
        terminal_support=fp.terminal_support if fp is not None else None,
    )
    timing_debug["pre_vetting_path"] = [p.model_dump() for p in warp_points]

    log.info("Step 8.5/12: Fitting continuous warp function")
    warp_fns, warp_segment_ranges, warp_path_result = fit_warp_function(
        warp_points,
        plan.ad_duration,
        plan.video_duration,
        anchor_fraction=config.warp_anchor_fraction,
        discontinuity_threshold=config.warp_discontinuity_threshold,
        terminal_support=fp.terminal_support if fp is not None else None,
    )
    warp_path_result.path_cost = warp_cost
    timing_debug["post_vetting_path"] = [p.model_dump() for p in warp_path_result.points]
    timing_debug["boundary_refinement"] = refine_warp_boundaries(
        warp_fns,
        warp_segment_ranges,
        warp_path_result,
        pair.y_vid,
        pair.y_ad,
        pair.sr,
    )
    timing_debug["refined_path"] = [p.model_dump() for p in warp_path_result.points]

    # Convert warp anchor points to Anchor objects for report compat
    plan.anchors = [
        Anchor(
            source_time=p.source_time,
            target_time=p.target_time,
            score=p.confidence,
            window=config.anchor_window_sec,
        )
        for p in warp_path_result.anchor_points
    ]
    plan.warp_fns = warp_fns
    plan.warp_segment_ranges = warp_segment_ranges
    plan.warp_path = warp_path_result
    plan.mode = "warp"


def try_warp(
    pair: AnalysisPair,
    plan: TimingPlan,
    config: SyncConfig,
    compute: CorrelationBackend,
    threads: int,
    offset_windows: list[float],
) -> bool:
    """Leave the plan available for piecewise fallback when matches are sparse."""
    from hearalong_companion_engine.align.candidate_lattice import build_candidate_lattice

    fp_hint_fn, search_radius = _window_hints(plan, config, offset_windows)
    progress = Progress()
    log.info(
        "Step 7/12: Building candidate lattice (search radius ±%.0f s, %s)",
        search_radius,
        f"{len(plan.evidence.fp.spans)} fingerprint span hints"
        if fp_hint_fn is not None
        else f"global hint {plan.global_offset or 0.0:+.2f} s",
    )
    with progress:
        lattice_task = progress.add_task("Building lattice", total=1)

        def _lattice_progress(cur: int, tot: int) -> None:
            progress.update(lattice_task, total=tot, completed=cur)

        lattice = build_candidate_lattice(
            pair.vid_feat,
            pair.ad_feat,
            y_vid=pair.y_vid,
            y_ad=pair.y_ad,
            audio_sr=pair.sr,
            window_sec=config.anchor_window_sec,
            step_sec=config.anchor_step_sec,
            search_radius_sec=search_radius,
            offset_hint=plan.global_offset or 0.0,
            offset_hint_fn=fp_hint_fn,
            max_candidates=config.warp_max_candidates,
            multiband=config.multiband,
            on_progress=_lattice_progress,
            compute=compute,
            threads=threads,
        )
        progress.update(lattice_task, completed=progress.tasks[lattice_task].total)

    windows_with_candidates = _augment(lattice, plan, config)
    if windows_with_candidates < 3:
        log.warning(
            "Only %d windows with candidates — falling back to piecewise",
            windows_with_candidates,
        )
        return False
    _fit(lattice, pair, plan, config, fp_hint_fn)
    return True
