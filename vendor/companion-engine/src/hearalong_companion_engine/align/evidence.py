"""Fingerprint evidence, content identity, and transfer-rate correction."""

from __future__ import annotations

import logging
from dataclasses import dataclass, field
from typing import TYPE_CHECKING

from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.features.analysis_pair import AnalysisPair
from hearalong_companion_engine.features.analysis_pair import extract_features

if TYPE_CHECKING:
    from hearalong_companion_engine.align.fingerprint import FingerprintResult

log = logging.getLogger("hearalong_companion_engine")


@dataclass
class Evidence:
    fp: FingerprintResult | None
    truncated: bool
    speed_stretch: float | None = None
    identity_check: dict = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


def _fmt_mmss(seconds: float) -> str:
    m, s = divmod(int(seconds), 60)
    return f"{m:02d}:{s:02d}"


def _fingerprint(pair: AnalysisPair):
    from hearalong_companion_engine.align.fingerprint import LandmarkExtractionError, fingerprint_align

    log.info("Step 4.5/12: Fingerprint landmark matching")
    try:
        return fingerprint_align(pair.y_vid, pair.y_ad, pair.sr)
    except LandmarkExtractionError:
        raise
    except Exception:
        log.exception("Fingerprinting failed — continuing without it")
        return None


def _correct_speed(pair: AnalysisPair, config: SyncConfig, evidence: Evidence) -> None:
    """Correct a PAL-style transfer before measuring offset and drift."""
    from hearalong_companion_engine.align.speed import detect_speed, stretch_fraction
    from hearalong_companion_engine.align.fingerprint import LandmarkExtractionError

    try:
        det = detect_speed(pair.y_vid, pair.y_ad, pair.sr, baseline=evidence.fp)
    except LandmarkExtractionError:
        raise
    except Exception:
        log.exception("Speed detection failed — continuing at native speed")
        return
    if det is None:
        return
    log.info(
        "Step 4.6/12: AD is speed-shifted ×%.6f (%+.2f%%) — correcting "
        "speed and pitch (PAL-style transfer)",
        det.stretch, det.percent,
    )
    from scipy.signal import resample_poly

    up, down = stretch_fraction(det.stretch)
    pair.y_ad = resample_poly(pair.y_ad, up, down).astype(pair.y_ad.dtype, copy=False)
    pair.ad_feat = extract_features(pair.y_ad, config)
    evidence.fp = det.fp
    evidence.speed_stretch = det.stretch
    evidence.warnings.append(
        f"AD was speed-corrected by ×{det.stretch:.6f} ({det.percent:+.2f}%) — "
        "PAL-style transfer detected; original speed and pitch restored"
    )


def assess_sources(pair: AnalysisPair, config: SyncConfig, ad_expected: float | None) -> Evidence:
    # Compare against the original decode length, not the speed-corrected track.
    ad_duration = pair.ad_duration
    ad_truncated = bool(ad_expected) and ad_expected - ad_duration > max(5.0, 0.01 * ad_expected)
    evidence = Evidence(_fingerprint(pair) if config.fingerprint else None, ad_truncated)
    if ad_truncated:
        evidence.warnings.append(
            f"AD file decoded to {_fmt_mmss(ad_duration)} but reports {_fmt_mmss(ad_expected)}: "
            "it looks truncated or damaged, so the end of the description is missing"
        )
    if evidence.fp is not None:
        from hearalong_companion_engine.quality import assess_content_identity
        if config.speed_detect:
            _correct_speed(pair, config, evidence)
        evidence.identity_check = assess_content_identity(evidence.fp, pair.ad_duration, video_duration=pair.video_duration)
        if evidence.identity_check["status"] != "pass":
            evidence.warnings.append(
                "Content identity needs review: " + "; ".join(evidence.identity_check["reasons"])
            )
        if evidence.identity_check["status"] == "fail":
            evidence.warnings.append("Output withheld: distributed content identity was not established")
            log.warning("Content identity failed; alignment evidence will be reported without rendering")
    return evidence


def fingerprint_debug(fp) -> dict:
    timing_debug: dict = {"policy_revision": "measured-cuts-terminal-v1"}
    if fp is not None:
        from dataclasses import asdict
        timing_debug["fingerprint"] = {
            "raw_match_count": fp.n_matches,
            "raw_bucket_support": fp.raw_bucket_support,
            "raw_match_t_ad": fp.raw_match_t_ad.tolist() if fp.raw_match_t_ad is not None else [],
            "raw_match_t_vid": fp.raw_match_t_vid.tolist() if fp.raw_match_t_vid is not None else [],
            "short_terminal_hypotheses": [asdict(s) for s in fp.short_terminal_spans],
            "terminal_support": [asdict(s) for s in fp.terminal_support],
            "match_t_ad": fp.match_t_ad.tolist() if fp.match_t_ad is not None else [],
            "match_t_vid": fp.match_t_vid.tolist() if fp.match_t_vid is not None else [],
        }
    return timing_debug


def unmatched_warnings(fp) -> list[str]:
    warnings: list[str] = []
    # Fingerprint bad spots: AD stretches whose landmarks match nowhere
    # in the video — different content, missing scenes, or a wrong pair.
    if fp is not None:
        for lo, hi in fp.unmatched:
            warnings.append(
                f"No fingerprint match for AD {_fmt_mmss(lo)}–{_fmt_mmss(hi)} "
                "— content may differ from the video there"
            )
        for lo, hi, off in fp.dropped_ranges:
            warnings.append(
                f"AD {_fmt_mmss(lo)}–{_fmt_mmss(hi)} matched repeated content "
                f"at an impossible position ({off:+.1f} s) — ignored"
            )
    return warnings
