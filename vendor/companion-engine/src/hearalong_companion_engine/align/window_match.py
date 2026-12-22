"""Compute normalized band correlations and refine the peaks of one window."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray
from scipy.signal import butter, find_peaks

from hearalong_companion_engine.align.filter_workspace import zero_phase
from hearalong_companion_engine.compute import CorrelationBackend
from hearalong_companion_engine.models import FeatureBundle, OffsetCandidate

# ── Multi-band correlation ───────────────────────────────────────────────────
# Narration mixed over the scene contaminates the speech band and dilutes a
# full-band correlation.  Splitting at these edges (Hz, at the ~4 kHz
# correlation rate) and normalizing per band keeps the clean bands' vote;
# the narration-dominant middle band gets the smallest weight.
_BAND_EDGES = (250.0, 1200.0)
_BAND_WEIGHTS = (0.4, 0.2, 0.4)  # low, mid (speech), high


@dataclass(frozen=True)
class Signals:
    """Read-only waveform and filter views shared by all window workers."""

    video: NDArray
    companion: NDArray
    seconds_per_sample: float
    video_lp: list[NDArray]
    companion_lp: list[NDArray]

    def correlate(self, video_window: slice, companion_window: slice, compute: CorrelationBackend) -> NDArray | None:
        v_full = self.video[video_window]
        a_full = self.companion[companion_window]
        if self.video_lp:
            # Weighted per-band normalized correlations:
            # low = L0, mid = L1 − L0 (speech), high = full − L1.
            v_l0 = self.video_lp[0][video_window]
            v_l1 = self.video_lp[1][video_window]
            a_l0 = self.companion_lp[0][companion_window]
            a_l1 = self.companion_lp[1][companion_window]
            pairs = (
                (v_l0, a_l0),
                (v_l1 - v_l0, a_l1 - a_l0),
                (v_full - v_l1, a_full - a_l1),
            )
            weights = _BAND_WEIGHTS
        else:
            pairs = ((v_full, a_full),)
            weights = (1.0,)

        norm_corr = None
        weight_sum = 0.0
        for (v_sig, a_sig), w_b in zip(pairs, weights):
            band = _norm_corr_of(v_sig, a_sig, compute)
            if band is None:
                continue
            if norm_corr is None:
                norm_corr = w_b * band
            else:
                norm_corr += w_b * band
            weight_sum += w_b
        if norm_corr is not None:
            norm_corr /= weight_sum
        return norm_corr


def prepare_signals(
    video_features: FeatureBundle,
    ad_features: FeatureBundle,
    y_vid: NDArray | None,
    y_ad: NDArray | None,
    audio_sr: int,
    multiband: bool,
) -> Signals:
    # Decide signal source: raw audio (preferred) or onset features
    if y_vid is not None and y_ad is not None:
        ds_factor = max(1, audio_sr // 4000)
        ds_sr = audio_sr / ds_factor

        def _ds(y: NDArray) -> NDArray:
            n = len(y) - len(y) % ds_factor
            return np.mean(y[:n].reshape(-1, ds_factor), axis=1)

        vid = _ds(y_vid).astype(np.float64)
        ad = _ds(y_ad).astype(np.float64)
        sec_per_sample = 1.0 / ds_sr
    else:
        vid = video_features.onset.astype(np.float64)
        ad = ad_features.onset.astype(np.float64)
        sec_per_sample = video_features.hop_length / video_features.sr
        multiband = False  # onset features are not a waveform

    # Band decomposition: two zero-phase lowpass copies per track; the three
    # bands are derived per window by subtraction (low = L0, mid = L1 − L0,
    # high = full − L1).  Zero-phase filtering keeps peak positions aligned
    # across bands so the combined correlation stays sub-sample sharp.
    vid_lp: list[NDArray] = []
    ad_lp: list[NDArray] = []
    if multiband:
        nyq = 0.5 / sec_per_sample
        for edge in _BAND_EDGES:
            sos = butter(4, edge / nyq, btype="low", output="sos")
            vid_lp.append(zero_phase(sos, vid, dtype=np.float32))
            ad_lp.append(zero_phase(sos, ad, dtype=np.float32))
    return Signals(vid, ad, sec_per_sample, vid_lp, ad_lp)


def _norm_corr_of(v_reg_in: NDArray, a_seg_in: NDArray, compute: CorrelationBackend) -> NDArray | None:
    """Normalized sliding correlation of one (pre-sliced) band pair."""
    a_seg = np.asarray(a_seg_in, np.float64)
    a_seg = a_seg - np.mean(a_seg)
    a_energy = np.sqrt(np.sum(a_seg**2))
    if a_energy < 1e-10:
        return None
    v_reg = np.asarray(v_reg_in, np.float64)
    v_reg = v_reg - np.mean(v_reg)
    result = compute.normalized_correlation(v_reg, a_seg, template_energy=a_energy)
    return result if len(result) else None


def rank_peaks(
    norm_corr: NDArray,
    *,
    search_start: int,
    win_samples: int,
    sec_per_sample: float,
    ad_center_sec: float,
    min_score: float,
    max_candidates: int,
) -> list[OffsetCandidate]:
    """Resolve competing offset hypotheses to sub-sample precision."""
    min_peak_dist = max(1, win_samples // 4)
    mean_corr = float(np.mean(np.abs(norm_corr)))
    peak_indices, _ = find_peaks(norm_corr, distance=min_peak_dist)

    if len(peak_indices) == 0:
        best_idx = int(np.argmax(norm_corr))
        if norm_corr[best_idx] >= min_score:
            peak_indices = np.array([best_idx])
        else:
            return []

    peak_scores = norm_corr[peak_indices]
    top_order = np.argsort(-peak_scores)[:max_candidates]
    top_indices = peak_indices[top_order]
    top_scores = peak_scores[top_order]

    mask = top_scores >= min_score
    top_indices = top_indices[mask]
    top_scores = top_scores[mask]

    if len(top_indices) == 0:
        return []

    # Build candidates with parabolic refinement and quality metrics
    candidates: list[OffsetCandidate] = []
    best_peak_score = float(top_scores[0])
    second_best = float(top_scores[1]) if len(top_scores) > 1 else 0.0

    for rank, (pidx, pscore) in enumerate(zip(top_indices, top_scores)):
        pidx = int(pidx)
        score = float(pscore)

        # Sub-sample parabolic interpolation
        sub = 0.0
        if 0 < pidx < len(norm_corr) - 1:
            y_prev = float(norm_corr[pidx - 1])
            y_peak = float(norm_corr[pidx])
            y_next = float(norm_corr[pidx + 1])
            denom = y_prev - 2.0 * y_peak + y_next
            if abs(denom) > 1e-12:
                sub = 0.5 * (y_prev - y_next) / denom
                score = float(y_peak - 0.25 * (y_prev - y_next) * sub)

        # Convert to offset in seconds
        vid_match_start = search_start + pidx + sub
        vid_center_sec = (vid_match_start + win_samples / 2) * sec_per_sample
        offset_sec = vid_center_sec - ad_center_sec

        # Quality metrics
        sharpness = score / max(mean_corr, 1e-10)
        if rank == 0:
            ratio = score / max(second_best, 1e-10)
            ratio = min(ratio, 10.0)
        else:
            ratio = score / max(best_peak_score, 1e-10)

        candidates.append(
            OffsetCandidate(
                offset_sec=offset_sec,
                score=score,
                peak_sharpness=sharpness,
                peak_ratio=ratio,
            )
        )
    return candidates
