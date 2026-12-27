"""Verify measured timing before applying the requested playback adjustment."""

from __future__ import annotations

import logging
from dataclasses import dataclass

from hearalong_companion_engine.align.evidence import unmatched_warnings
from hearalong_companion_engine.align.strategy import TimingPlan
from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.models import SegmentMap

log = logging.getLogger("hearalong_companion_engine")


@dataclass
class Assessment:
    confidence: float
    warnings: list[str]
    median_ms: float | None
    p95_ms: float | None


def _residuals(plan: TimingPlan) -> tuple[float | None, float | None]:
    fp = plan.evidence.fp
    # Independent cross-check — landmarks located content globally, the
    # warp came from windowed correlation; agreement is what "verified"
    # means, and it feeds the confidence score.
    fp_res_p50: float | None = None
    fp_res_p95: float | None = None
    if plan.warp_fns is not None and fp is not None and fp.match_t_ad is not None and len(fp.match_t_ad):
        from hearalong_companion_engine.align.confidence import local_fingerprint_residuals

        res = local_fingerprint_residuals(
            plan.warp_fns,
            plan.warp_segment_ranges,
            fp.match_t_ad,
            fp.match_t_vid,
        )
        plan.timing_debug["local_fit_residuals"] = res
        if res["p95_ms"] is not None:
            fp_res_p50, fp_res_p95 = res["p50_ms"], res["p95_ms"]
            log.info(
                "Verification: warp vs %d fingerprint matches — local median %.0f ms, worst local p95 %.0f ms",
                len(fp.match_t_ad),
                fp_res_p50,
                fp_res_p95,
            )
        if res["status"] != "pass":
            bad = [b for b in res["buckets"] if b["strong"] and b["p95_abs_sec"] > 0.15]
            for bucket in bad:
                plan.evidence.warnings.append(
                    f"Local timing needs review at AD {bucket['start_sec']:.0f}–{bucket['end_sec']:.0f} s: "
                    f"coherent residual {bucket['lag_sec']:+.3f} s"
                )
    return fp_res_p50, fp_res_p95


def _adjust_timing(plan: TimingPlan, adjust: float) -> None:
    if plan.warp_fns is not None and adjust:
        for fn in plan.warp_fns:
            fn.c[-1] += adjust  # Shift each polynomial's constant only.
        seen: set[int] = set()
        for point in plan.warp_path.points + plan.warp_path.anchor_points:
            if id(point) not in seen:
                point.target_time += adjust
                seen.add(id(point))
    if adjust:
        for anchor in plan.anchors:
            anchor.target_time += adjust

    # Clip source and destination together. Clamping dst_start alone loses
    # negative offsets and replays the removed leading AD at video time 0.
    clipped_segments: list[SegmentMap] = []
    for seg in plan.segments:
        dst_start = seg.dst_start + adjust
        src_start = max(seg.src_start, seg.src_start - dst_start / seg.stretch)
        src_end = min(seg.src_end, seg.src_start + (plan.video_duration - dst_start) / seg.stretch)
        if src_end <= src_start:
            continue
        clipped_segments.append(
            seg.model_copy(
                update={
                    "src_start": src_start,
                    "src_end": src_end,
                    "dst_start": dst_start + (src_start - seg.src_start) * seg.stretch,
                    "dst_end": dst_start + (src_end - seg.src_start) * seg.stretch,
                    "offset": dst_start + (src_start - seg.src_start) * seg.stretch - src_start,
                }
            )
        )
    plan.segments = clipped_segments
    if plan.warp_fns is not None:
        plan.timing_debug["segment_ranges"] = [list(r) for r in plan.warp_segment_ranges]
        plan.timing_debug["fitted_pchip"] = [{"x": fn.x.tolist(), "c": fn.c.tolist()} for fn in plan.warp_fns]


def verify_plan(plan: TimingPlan, config: SyncConfig) -> Assessment:
    from hearalong_companion_engine.align.confidence import compute_confidence

    median, p95 = _residuals(plan)
    confidence, warnings = compute_confidence(
        plan.anchors,
        plan.segments,
        plan.ad_duration,
        plan.video_duration,
        mode=plan.mode,
        warp_path=plan.warp_path,
        fp_residual_p95_ms=p95,
    )
    if plan.evidence.truncated:
        confidence = min(confidence, max(0.0, config.confidence_threshold - 0.01))

    # The manual adjustment belongs to playback, not the confidence measurement.
    _adjust_timing(plan, config.offset_adjust)
    warnings = plan.evidence.warnings + warnings + unmatched_warnings(plan.evidence.fp)
    return Assessment(confidence, warnings, median, p95)
