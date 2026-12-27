"""Choose the simplest viable timing map for the measured pair."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from hearalong_companion_engine.align.evidence import Evidence, fingerprint_debug
from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.features.analysis_pair import AnalysisPair
from hearalong_companion_engine.models import Anchor, SegmentMap, WarpPath
from hearalong_companion_engine.utils.progress import Progress

if TYPE_CHECKING:
    from scipy.interpolate import PchipInterpolator

    from hearalong_companion_engine.compute import CorrelationBackend

log = logging.getLogger("hearalong_companion_engine")


@dataclass
class TimingPlan:
    """Only the results needed for verification, rendering, and reporting."""

    mode: str
    video_duration: float
    ad_duration: float
    evidence: Evidence
    timing_debug: dict
    global_offset: float | None = None
    drift_ppm: float | None = None
    anchors: list[Anchor] = field(default_factory=list)
    segments: list[SegmentMap] = field(default_factory=list)
    warp_fns: list[PchipInterpolator] | None = None
    warp_segment_ranges: list[tuple[float, float]] | None = None
    warp_path: WarpPath | None = None
    fp_anchor_windows: int = 0


@dataclass(frozen=True)
class Estimates:
    offset: float
    offset_conf: float
    offset_windows: list[float]
    drift_ppm: float
    drift_conf: float
    drift_intercept: float


def _measure(pair: AnalysisPair, plan: TimingPlan, compute: CorrelationBackend) -> Estimates:
    from hearalong_companion_engine.align.drift import estimate_drift
    from hearalong_companion_engine.align.global_offset import estimate_global_offset

    progress = Progress()
    vid_feat, ad_feat = pair.vid_feat, pair.ad_feat
    y_vid, y_ad, sr = pair.y_vid, pair.y_ad, pair.sr
    log.info("Step 5/12: Estimating global offset")
    offset, offset_conf, offset_windows = estimate_global_offset(
        vid_feat,
        ad_feat,
        y_vid=y_vid,
        y_ad=y_ad,
        sr=sr,
        compute=compute,
    )
    plan.global_offset = offset

    log.info("Step 6/12: Estimating drift")
    with progress:
        drift_task = progress.add_task("Estimating drift", total=11)

        def _drift_progress(cur: int, tot: int) -> None:
            progress.update(drift_task, completed=cur)

        drift, drift_conf, drift_anchors, drift_intercept = estimate_drift(
            vid_feat,
            ad_feat,
            offset_hint=offset,
            y_vid=y_vid,
            y_ad=y_ad,
            audio_sr=sr,
            on_progress=_drift_progress,
            compute=compute,
        )
        progress.update(drift_task, completed=11)
    plan.drift_ppm = drift
    # The drift estimator measures at video times; reports map AD time to video time.
    plan.anchors = [
        a.model_copy(update={"source_time": a.target_time, "target_time": a.source_time}) for a in drift_anchors
    ]
    return Estimates(offset, offset_conf, offset_windows, drift, drift_conf, drift_intercept)


def _try_linear(plan: TimingPlan, config: SyncConfig, estimates: Estimates) -> bool:
    fp, mode = plan.evidence.fp, plan.mode
    offset_conf = estimates.offset_conf
    # Distinct fingerprint offset spans mean the material has edits a
    # single global offset cannot represent.
    fp_edits = (
        fp is not None
        and fp.strong
        and len(fp.spans) >= 2
        and (max(s.offset for s in fp.spans) - min(s.offset for s in fp.spans)) > 0.25
    )
    if fp_edits and mode == "auto" and offset_conf >= config.confidence_threshold:
        log.warning(
            "Fingerprint found %d offset spans (spread %.1f s) — a single "
            "global offset would misalign part of the track; using warp",
            len(fp.spans),
            max(s.offset for s in fp.spans) - min(s.offset for s in fp.spans),
        )
    elif fp_edits and mode in ("offset", "drift"):
        log.warning(
            "Fingerprint found %d distinct offset spans but --mode %s was "
            "requested — part of the track will likely be misaligned",
            len(fp.spans),
            mode,
        )

    if mode in ("offset", "drift") or (mode == "auto" and offset_conf >= config.confidence_threshold and not fp_edits):
        _set_linear_map(plan, config, estimates)
        return True
    if mode == "warp":
        log.info(
            "Offset/drift collected as hints for warp (offset=%.3f s, drift=%.1f ppm)",
            estimates.offset,
            estimates.drift_ppm,
        )
    else:
        log.info("Offset mode insufficient (conf=%.3f), trying warp", offset_conf)
    return False


def _set_linear_map(plan: TimingPlan, config: SyncConfig, estimates: Estimates) -> None:
    drift_ppm, drift_conf = estimates.drift_ppm, estimates.drift_conf
    # When drift is significant, use the drift intercept (offset at t=0)
    # rather than the global average offset, because stretching is
    # anchored at t=0 in the source.
    use_drift = (
        plan.mode != "offset"
        and len(plan.anchors) >= 3
        and abs(drift_ppm) > 10
        and drift_conf >= config.confidence_threshold
    )
    if use_drift:
        base_offset = estimates.drift_intercept
        stretch = 1.0 + drift_ppm / 1e6
    else:
        base_offset = estimates.offset
        stretch = 1.0

    # Clamp stretch to ±max_stretch
    stretch = max(1.0 - config.max_stretch, min(1.0 + config.max_stretch, stretch))

    dst_end = base_offset + plan.ad_duration * stretch
    best_conf = drift_conf if use_drift else estimates.offset_conf
    if abs(drift_ppm) > 10 and not use_drift:
        plan.evidence.warnings.append("Drift estimate was not reliable enough; using the global offset")

    plan.segments = [
        SegmentMap(
            src_start=0.0,
            src_end=plan.ad_duration,
            dst_start=base_offset,
            dst_end=dst_end,
            offset=base_offset,
            stretch=stretch,
            confidence=best_conf,
        )
    ]

    if use_drift:
        plan.mode = "drift"
        log.info(
            "Mode: %s with drift correction (conf=%.3f, base_offset=%.3f s (intercept), drift=%.1f ppm = %.3f s/hr)",
            plan.mode,
            best_conf,
            base_offset,
            drift_ppm,
            drift_ppm * 3600 / 1e6,
        )
    else:
        plan.mode = "offset"
        log.info("Mode: offset (conf=%.3f)", best_conf)


def _piecewise(pair: AnalysisPair, plan: TimingPlan, config: SyncConfig) -> None:
    from hearalong_companion_engine.align.anchors import find_anchors
    from hearalong_companion_engine.align.piecewise_map import build_piecewise_map

    progress = Progress()
    log.info("Step 7/12: Anchor search (piecewise)")
    with progress:
        anchor_task = progress.add_task("Searching anchors", total=1)

        def _anchor_progress(cur: int, tot: int) -> None:
            progress.update(anchor_task, total=tot, completed=cur)

        plan.anchors = find_anchors(
            pair.vid_feat,
            pair.ad_feat,
            window_sec=config.anchor_window_sec,
            step_sec=config.anchor_step_sec,
            on_progress=_anchor_progress,
        )
        progress.update(anchor_task, completed=progress.tasks[anchor_task].total)

    log.info("Step 8/12: Building piecewise map")
    plan.segments = build_piecewise_map(plan.anchors, pair.ad_duration, pair.video_duration, config)
    plan.mode = "piecewise"


def plan_timing(
    pair: AnalysisPair, evidence: Evidence, config: SyncConfig, compute: CorrelationBackend, threads: int
) -> TimingPlan:
    plan = TimingPlan(config.mode, pair.video_duration, pair.ad_duration, evidence, fingerprint_debug(evidence.fp))
    if config.mode != "piecewise":
        estimates = _measure(pair, plan, compute)
        if _try_linear(plan, config, estimates):
            return plan

        from hearalong_companion_engine.align.warp_strategy import try_warp

        if try_warp(pair, plan, config, compute, threads, estimates.offset_windows):
            return plan
    _piecewise(pair, plan, config)
    return plan
