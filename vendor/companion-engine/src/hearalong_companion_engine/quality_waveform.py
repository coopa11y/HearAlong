"""Independent local verification using carrier waveform and band envelopes."""

from __future__ import annotations

from typing import Any

import numpy as np
from scipy.ndimage import uniform_filter1d
from scipy.signal import butter, fftconvolve, resample_poly, sosfiltfilt

from hearalong_companion_engine.quality_signal import raw_peak_supported, reassess_envelope_conflict, signal_levels


def waveform_correlation(
    main: np.ndarray,
    ad: np.ndarray,
    sr: int,
    *,
    guard_sec: float = 2.0,
    absolute_rms_floor: float = 1e-6,
    relative_energy_floor: float = 1e-6,
    template_bounds: tuple[int, int] | None = None,
) -> dict[str, Any]:
    """Independent Pearson lag; positive lag means main time minus AD time.

    The central main template searches the AD guard. Numerically suspect and
    near-silent positions are rejected before normalization, not score-clipped
    into spurious matches. The relative floor is based on local signal energy.
    """
    x, y = np.asarray(main, dtype=np.float64), np.asarray(ad, dtype=np.float64)
    guard = round(guard_sec * sr)
    weak: dict[str, Any] = {"status": "weak", "reason": "insufficient samples", "lag_sec": None, "score": 0.0}
    start, end = template_bounds if template_bounds is not None else (guard, len(x) - guard)
    if (
        not (0 <= start < end <= len(x))
        or end - start < max(round(sr * 0.5), 2)
        or not np.isfinite(x).all()
        or not np.isfinite(y).all()
    ):
        return weak
    template = x[start:end].copy()
    template -= template.mean()
    # Removing a large DC component before cumulative sums avoids cancellation
    # of almost equal squared totals for a quiet template in an offset signal.
    y = y - np.mean(y)
    n = len(template)
    energy = float(np.dot(template, template))
    reference_power = max(float(np.mean((x - x.mean()) ** 2)), float(np.mean(y * y)))
    floor_power = max(absolute_rms_floor**2, reference_power * relative_energy_floor)
    weak.update(template_rms=float(np.sqrt(energy / n)), energy_floor_rms=float(np.sqrt(floor_power)))
    if energy / n <= floor_power or len(y) < n:
        return {**weak, "reason": "template energy below absolute or relative floor"}
    prefix = np.r_[0.0, np.cumsum(y, dtype=np.float64)]
    square = np.r_[0.0, np.cumsum(y * y, dtype=np.float64)]
    sums = prefix[n:] - prefix[:-n]
    energies = square[n:] - square[:-n] - sums * sums / n
    usable = energies > n * floor_power
    numerators = fftconvolve(y, template[::-1], mode="valid")
    scores = np.full(len(numerators), -np.inf)
    scores[usable] = numerators[usable] / np.sqrt(energy * energies[usable])
    # Rounding excursions of a few ULPs are benign; a physically impossible
    # correlation signals bad normalization and is excluded, never accepted.
    scores[np.abs(scores) > 1.0 + 1e-6] = -np.inf
    if not np.isfinite(scores).any():
        return {**weak, "reason": "search energy below floor or normalization unstable"}
    peak = int(np.argmax(scores))
    score = min(1.0, float(scores[peak]))
    fractional = 0.0
    if 0 < peak < len(scores) - 1 and np.isfinite(scores[peak - 1 : peak + 2]).all():
        before, at, after = scores[peak - 1 : peak + 2]
        denominator = before - 2 * at + after
        if abs(denominator) > 1e-12:
            fractional = float(np.clip(0.5 * (before - after) / denominator, -0.5, 0.5))
    outside = scores.copy()
    exclude = round(0.15 * sr)
    outside[max(0, peak - exclude) : min(len(scores), peak + exclude + 1)] = -np.inf
    competing = max(0.0, float(np.max(outside)))
    ratio = score / max(competing, 1e-12)
    # Diagnostic only: alignment callers retain the original score/ratio gate.
    # QC can combine weak but statistically distinctive peaks across separate
    # frequency bands when loud narration suppresses normalized amplitude.
    background = outside[np.isfinite(outside)]
    median = float(np.median(background)) if len(background) else 0.0
    noise = float(1.4826 * np.median(np.abs(background - median))) if len(background) else 0.0
    peak_z = (score - median) / noise if noise > 1e-12 else 0.0
    bounded_zero = abs(peak - start) <= 1
    strong = score >= 0.30 and ratio >= 1.08 and (0 < peak < len(scores) - 1 or bounded_zero)
    return {
        "status": "strong" if strong else "weak",
        "reason": "" if strong else "ambiguous waveform peak",
        "lag_sec": -(peak + fractional - start) / sr,
        "score": score,
        "peak_ratio": ratio,
        "template_rms": weak["template_rms"],
        "search_rms": float(np.sqrt(max(energies[peak], 0) / n)),
        "energy_floor_rms": weak["energy_floor_rms"],
        "competing_score": competing,
        "peak_z": float(peak_z),
        "background_median": median,
        "background_mad_sigma": noise,
        "usable_peak": bool(0 < peak < len(scores) - 1 or bounded_zero),
    }


def _agreeing_group(
    rows: list[dict[str, Any]], *, min_count: int = 2, max_disagreement_sec: float = 0.035
) -> tuple[list[dict[str, Any]], bool]:
    groups = [
        tuple(
            i
            for i, other in enumerate(rows)
            if row["lag_sec"] <= other["lag_sec"] <= row["lag_sec"] + max_disagreement_sec
        )
        for row in rows
    ]
    # Every member must agree with every other member. Center-radius grouping
    # could otherwise chain distant modes through a middle band.
    groups = sorted(set(groups), key=lambda group: (-len(group), -sum(rows[i].get("score", 0) for i in group), group))
    ambiguous = bool(len(groups) > 1 and len(groups[0]) == len(groups[1]) and set(groups[0]).isdisjoint(groups[1]))
    return ([rows[i] for i in groups[0]] if groups and len(groups[0]) >= min_count and not ambiguous else []), ambiguous


def _carrier_matches(bands, signal):
    # Full-band and low-band correlation can reflect the very same decaying
    # rumble. Require two disjoint frequency bands rather than counting that
    # single physical feature twice.
    strong = [row for name, row in bands.items() if name != "full" and row["status"] == "strong"]
    agreeing, competing_groups = _agreeing_group(strong)
    # One extremely clear full-band result is sufficient independent evidence;
    # ambiguous narration normally needs agreement between two filtered bands.
    full = bands["full"]
    if (
        not agreeing
        and not competing_groups
        and full["status"] == "strong"
        and full["score"] >= 0.85
        and full["peak_ratio"] >= 1.5
    ):
        agreeing = [full]
    method = "waveform" if agreeing else None
    statistical_consensus = []
    if not agreeing and not competing_groups and signal["state"] != "near_silent":
        statistical = [
            {"name": name, **row} for name, row in bands.items() if name != "full" and raw_peak_supported(row)
        ]
        # These are carrier waveform peaks after identical zero-phase filters,
        # not coarse energy-envelope events. Require sample-timing agreement
        # within five milliseconds; a broad fifteen-ms coincidence admitted
        # unrelated narration peaks in different frequency bands.
        statistical_consensus, ambiguous = _agreeing_group(statistical, max_disagreement_sec=0.005)
        # One specific band identifies the lag; the other disjoint band's
        # statistically distinctive peak independently corroborates it, even
        # when that band's repeated musical notes admit several alternatives.
        if (
            statistical_consensus
            and not ambiguous
            and any(raw_peak_supported(r, require_unique=True) for r in statistical_consensus)
        ):
            agreeing = statistical_consensus
            method = "cross_band_waveform"
        else:
            statistical_consensus = []
    return agreeing, method, statistical_consensus, competing_groups


def _envelope_matches(filtered, bounds, sr):
    """Consider envelopes only when the waveform has no competing strong lags."""
    envelopes = {}
    envelope_audio = {}
    # Remixed/pitch-processed tracks can share timed sound events while
    # individual carrier samples decorrelate. Envelopes provide a separate
    # estimator with stricter multiband agreement and peak specificity.
    for name, xx, yy in filtered:
        a = np.sqrt(np.maximum(uniform_filter1d(np.asarray(xx, dtype=np.float64) ** 2, max(1, round(0.02 * sr))), 0))
        b = np.sqrt(np.maximum(uniform_filter1d(np.asarray(yy, dtype=np.float64) ** 2, max(1, round(0.02 * sr))), 0))
        a, b = resample_poly(a, 100, sr), resample_poly(b, 100, sr)
        envelope_audio[name] = (a, b)
        envelope_bounds = (round(bounds[0] / sr * 100), min(len(a), round(bounds[1] / sr * 100)))
        envelopes[name] = waveform_correlation(a, b, 100, template_bounds=envelope_bounds)
    clear = [
        r for r in envelopes.values() if r["status"] == "strong" and r["score"] >= 0.55 and r["peak_ratio"] >= 1.30
    ]
    agreeing, _ = _agreeing_group(clear)
    if not agreeing:
        clear = [
            r for r in envelopes.values() if r["status"] == "strong" and r["score"] >= 0.40 and r["peak_ratio"] >= 1.15
        ]
        agreeing, _ = _agreeing_group(clear, min_count=3)
    return envelopes, envelope_audio, agreeing


def _chunk_matches(envelope_audio, bounds, sr, left, duration):
    chunks = []
    # Intermittent narration can dominate a long energy template.
    # Search disjoint shorter pieces without any expected-zero bias;
    # require three separate pieces, each backed by two bands, to
    # agree. A single lucky short peak cannot approve the region.
    count = max(3, int(duration // 3))
    for chunk_start in np.linspace(bounds[0] / sr, bounds[1] / sr - 2.0, count):
        a0, b0 = round(chunk_start * 100), round((chunk_start + 2.0) * 100)
        chunk_bands = {}
        for name, (a, b) in envelope_audio.items():
            lo, hi = max(0, a0 - 200), min(len(a), b0 + 200)
            row = waveform_correlation(a[lo:hi], b[lo:hi], 100, template_bounds=(a0 - lo, b0 - lo))
            chunk_bands[name] = row
        clear = [
            r
            for r in chunk_bands.values()
            if r["status"] == "strong" and r["score"] >= 0.55 and r["peak_ratio"] >= 1.30
        ]
        agreed, ambiguous = _agreeing_group(clear)
        chunks.append(
            {
                "start_sec": left / sr + chunk_start,
                "end_sec": left / sr + chunk_start + 2.0,
                "status": "strong" if agreed and not ambiguous else "weak",
                "lag_sec": float(np.median([r["lag_sec"] for r in agreed])) if agreed else None,
                "bands": chunk_bands,
            }
        )
    strong_chunks = [r for r in chunks if r["status"] == "strong"]
    chunk_consensus, ambiguous = _agreeing_group(strong_chunks, min_count=3)
    # Any other independently strong chunk outside the consensus is a
    # local inconsistency, even if the majority of the window agrees.
    if chunk_consensus and (
        ambiguous
        or any(abs(r["lag_sec"] - np.median([c["lag_sec"] for c in chunk_consensus])) > 0.10 for r in strong_chunks)
    ):
        chunk_consensus = []
    return chunks, chunk_consensus


def _check_conflicts(agreeing, method, bands, start, end):
    conflict = None
    if agreeing and method in {"band_energy_envelope", "separated_envelope_chunks"}:
        envelope_lag = float(np.median([r["lag_sec"] for r in agreeing]))
        reassessment = reassess_envelope_conflict(
            {"status": "strong", "lag_sec": envelope_lag, "method": method, "bands": bands}
        )
        if reassessment["decision"] == "conflict":
            # Narration can share another scene's amplitude pattern without
            # sharing its waveform. Such an envelope peak does not establish
            # a rendered delay when surviving, distinctive bed audio disagrees.
            conflict = reassessment["waveform"]["conflict"]
            agreeing, method = [], None
        elif reassessment["decision"] == "remeasure":
            conflict = {
                "reason": "Raw carrier statistics are incomplete",
                "missing_statistics": reassessment["missing_statistics"],
            }
            agreeing, method = [], None
    if agreeing and method in {"waveform", "cross_band_waveform"}:
        consensus_lag = float(np.median([r["lag_sec"] for r in agreeing]))
        contrary_raw = [
            {"name": name, **row}
            for name, row in bands.items()
            if name != "full"
            and raw_peak_supported(row, require_unique=True)
            and abs(row["lag_sec"] - consensus_lag) > 0.10
        ]
        if contrary_raw:
            conflict = {
                "kind": "mixed_raw_lags",
                "reason": "Disjoint frequency bands support incompatible local lags",
                "consensus_lag_sec": consensus_lag,
                "consensus_method": method,
                "raw_bands": contrary_raw,
                "suggested_windows": [
                    {"start_sec": float(t), "end_sec": min(end, float(t + 2))}
                    for t in np.arange(start, max(start, end - 1), 1.0)
                ],
            }
            agreeing, method = [], None
    return agreeing, method, conflict


def _waveform_window(
    main: np.ndarray, ad: np.ndarray, sr: int, start: float, end: float, *, search_radius_sec: float = 2.0
) -> dict[str, Any]:
    # Shift the bounded search at the ends so the template itself still covers
    # the requested short tail; guards never require extrapolated audio.
    size = min(len(main), len(ad))
    signal = signal_levels(main, ad, sr, start, end)
    left, right = max(0, round((start - search_radius_sec) * sr)), min(size, round((end + search_radius_sec) * sr))
    x, y = main[left:right], ad[left:right]
    guard = min(2.0, max(0.0, (len(x) / sr - 2.0) / 4))
    bounds = (max(0, round(start * sr) - left), min(len(x), round(end * sr) - left))
    bands: dict[str, dict[str, Any]] = {"full": waveform_correlation(x, y, sr, guard_sec=guard, template_bounds=bounds)}
    filtered = [("full", x, y)]
    for name, lo, hi in (("low", 80.0, 250.0), ("mid", 250.0, 1200.0), ("high", 1200.0, min(7000.0, sr * 0.45))):
        if hi <= lo or hi >= sr / 2 or len(x) < sr:
            continue
        sos = butter(4, (lo, hi), btype="bandpass", fs=sr, output="sos")
        xx, yy = sosfiltfilt(sos, x), sosfiltfilt(sos, y)
        filtered.append((name, xx, yy))
        bands[name] = waveform_correlation(xx, yy, sr, guard_sec=guard, template_bounds=bounds)
    agreeing, method, statistical_consensus, competing_groups = _carrier_matches(bands, signal)
    envelopes = {}
    chunks: list[dict[str, Any]] = []
    chunk_consensus: list[dict[str, Any]] = []
    if not agreeing and not competing_groups and end - start >= 3:
        envelopes, envelope_audio, agreeing = _envelope_matches(filtered, bounds, sr)
        if agreeing:
            method = "band_energy_envelope"
        elif end - start >= 8:
            chunks, chunk_consensus = _chunk_matches(envelope_audio, bounds, sr, left, end - start)
            if chunk_consensus:
                agreeing = chunk_consensus
                method = "separated_envelope_chunks"
    agreeing, method, conflict = _check_conflicts(agreeing, method, bands, start, end)
    return {
        "status": "strong" if agreeing else "weak",
        "lag_sec": float(np.median([r["lag_sec"] for r in agreeing])) if agreeing else None,
        "method": method,
        "bands": bands,
        "envelopes": envelopes,
        "chunks": chunks,
        "chunk_consensus": chunk_consensus,
        "conflict": conflict,
        "statistical_consensus": statistical_consensus,
        "signal": signal,
        "template_start_sec": start,
        "template_end_sec": end,
        "sample_start_sec": left / sr,
        "sample_end_sec": right / sr,
    }
