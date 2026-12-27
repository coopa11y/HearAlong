"""Build a candidate lattice — top-K offset hypotheses per analysis window.

Uses raw-audio cross-correlation (downsampled to ~4 kHz) for robustness
against repetitive musical content, with speech-likeness scoring per window.
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed

import librosa
import numpy as np
from numpy.typing import NDArray

from hearalong_companion_engine.align.window_match import prepare_signals, rank_peaks
from hearalong_companion_engine.compute import CorrelationBackend
from hearalong_companion_engine.hardware import effective_thread_count, worker_initializer
from hearalong_companion_engine.models import CandidateWindow, FeatureBundle, OffsetCandidate

log = logging.getLogger("hearalong_companion_engine")


def build_candidate_lattice(
    video_features: FeatureBundle,
    ad_features: FeatureBundle,
    *,
    y_vid: NDArray | None = None,
    y_ad: NDArray | None = None,
    audio_sr: int = 16000,
    window_sec: float = 8.0,
    step_sec: float = 2.0,
    search_radius_sec: float = 30.0,
    offset_hint: float = 0.0,
    offset_hint_fn: Callable[[float], float] | None = None,
    min_score: float = 0.3,
    max_candidates: int = 5,
    multiband: bool = True,
    on_progress: Callable[[int, int], None] | None = None,
    compute: CorrelationBackend | None = None,
    threads: int | None = None,
) -> list[CandidateWindow]:
    """Scan the AD track in windows and keep top-K offset candidates per window.

    When *y_vid* and *y_ad* are provided, uses raw-audio cross-correlation
    (downsampled to ~4 kHz) instead of onset features.  This is substantially
    more robust in music-heavy regions where onset patterns repeat.

    *offset_hint* (seconds, positive = AD shifts later) centres each window's
    video search region on the prevailing global offset, so ``search_radius_sec``
    buys room for *edits around that offset* rather than being spent reaching
    the offset itself.  *offset_hint_fn*, when given, overrides it per window:
    called with the window's AD-time centre, it returns that window's expected
    offset (e.g. from fingerprint spans), so even huge edits need only a small
    radius.

    Returns a list of :class:`CandidateWindow`, one per analysis position.
    """
    compute = compute if compute is not None else CorrelationBackend("cpu")
    signals = prepare_signals(video_features, ad_features, y_vid, y_ad, audio_sr, multiband)
    sec_per_sample = signals.seconds_per_sample
    win_samples = int(window_sec / sec_per_sample)
    step_samples = int(step_sec / sec_per_sample)
    search_samples = int(search_radius_sec / sec_per_sample)
    hint_samples = round(offset_hint / sec_per_sample)

    # Precompute mel spectrogram info for speech scoring
    mel = ad_features.mel  # (n_mels, n_frames), dB re track max
    mel_hop_sec = ad_features.hop_length / ad_features.sr
    n_mels = mel.shape[0]
    # Narration band: ~100-4000 Hz.  Mel bins are not linearly spaced in Hz,
    # so map through the same mel frequencies the spectrogram was built with.
    mel_freqs = librosa.mel_frequencies(n_mels=n_mels, fmin=0.0, fmax=ad_features.sr / 2.0)
    narration_lo = int(np.searchsorted(mel_freqs, 100.0))
    narration_hi = max(narration_lo + 1, int(np.searchsorted(mel_freqs, 4000.0)))

    ad_positions = range(0, len(signals.companion) - win_samples, step_samples)

    def _one_window(ad_start: int) -> CandidateWindow:
        companion_window = slice(ad_start, ad_start + win_samples)
        ad_seg = signals.companion[companion_window].copy()
        ad_seg -= np.mean(ad_seg)
        ad_energy = np.sqrt(np.sum(ad_seg**2))
        ad_center_sec = (ad_start + win_samples / 2) * sec_per_sample
        if ad_energy < 1e-10:
            return CandidateWindow(source_center=ad_center_sec, candidates=[], speech_score=0.0, energy=0.0)

        # Search region in video, centred on the expected offset for this
        # window (fingerprint-informed when available, global otherwise)
        if offset_hint_fn is not None:
            h = round(offset_hint_fn(ad_center_sec) / sec_per_sample)
        else:
            h = hint_samples
        nominal_vid_start = ad_start + h
        search_start = max(0, nominal_vid_start - search_samples)
        search_end = min(len(signals.video), nominal_vid_start + search_samples + win_samples)

        candidates = []
        if search_end - search_start >= win_samples:
            correlation = signals.correlate(slice(search_start, search_end), companion_window, compute)
            if correlation is not None:
                candidates = rank_peaks(
                    correlation,
                    search_start=search_start,
                    win_samples=win_samples,
                    sec_per_sample=sec_per_sample,
                    ad_center_sec=ad_center_sec,
                    min_score=min_score,
                    max_candidates=max_candidates,
                )
        if not candidates:
            return CandidateWindow(
                source_center=ad_center_sec,
                candidates=[],
                speech_score=0.0,
                energy=float(ad_energy),
            )

        # Speech-likeness score from mel spectrogram
        speech_score = _compute_speech_score(
            mel,
            mel_hop_sec,
            ad_center_sec,
            window_sec,
            narration_lo,
            narration_hi,
        )

        return CandidateWindow(
            source_center=ad_center_sec,
            candidates=candidates,
            speech_score=speech_score,
            energy=float(ad_energy),
        )

    return _scan_windows(ad_positions, _one_window, threads, on_progress)


def _scan_windows(
    ad_positions: range,
    one_window: Callable[[int], CandidateWindow],
    threads: int | None,
    on_progress: Callable[[int, int], None] | None,
) -> list[CandidateWindow]:
    total_windows = len(ad_positions)

    # Windows are independent, and numpy/scipy release the GIL for the heavy
    # array work (the FFTs dominate), so a thread pool spreads the scan across
    # every core without copying the waveforms.  Windows are batched into
    # chunks so scheduling overhead stays negligible.  Results keep scan order.
    def _chunk(idx_start: int, idx_end: int) -> list[CandidateWindow]:
        return [one_window(ad_positions[i]) for i in range(idx_start, idx_end)]

    slots: list[list[CandidateWindow]] = []
    if total_windows:
        # The compute backend funnels GPU calls through one device worker,
        # bounding FFT memory and plan caches. CPU preprocessing, small auto
        # correlations, and peak picking can still run concurrently here.
        n_workers = min(32, effective_thread_count(threads), total_windows)
        chunk_len = max(1, min(64, total_windows // (n_workers * 4) or 1))
        bounds = list(range(0, total_windows, chunk_len))
        slots = [[] for _ in bounds]
        with ThreadPoolExecutor(
            max_workers=n_workers, initializer=worker_initializer(threads, native_threads=1)
        ) as pool:
            futures = {pool.submit(_chunk, b, min(b + chunk_len, total_windows)): i for i, b in enumerate(bounds)}
            n_done = 0
            for future in as_completed(futures):
                result = future.result()
                slots[futures[future]] = result
                n_done += len(result)
                if on_progress is not None:
                    on_progress(n_done, total_windows)

    lattice: list[CandidateWindow] = [w for chunk in slots for w in chunk]

    log.info(
        "Candidate lattice: %d windows, %d with candidates (avg %.1f candidates/window)",
        len(lattice),
        sum(1 for w in lattice if w.candidates),
        np.mean([len(w.candidates) for w in lattice if w.candidates]) if any(w.candidates for w in lattice) else 0,
    )
    return lattice


def augment_lattice_with_fingerprint(
    lattice: list[CandidateWindow],
    fp,
    *,
    half_window: float = 4.0,
    min_matches: int = 6,
    max_score: float = 0.8,
    only_weak: bool = False,
) -> int:
    """Append fingerprint-derived offset candidates to a starved lattice.

    When two sources carry different *mixes* of the same material (remastered
    release vs. original-mix AD bed), dense correlation features starve while
    sparse landmark matches still lock on.  Each window whose ±*half_window*
    neighbourhood holds at least *min_matches* inlier match pairs gets a
    candidate at their median offset, scored by local match density — above
    the decoder's synthetic bridges (0.1) and weak spurious peaks, below a
    strong genuine correlation (capped at *max_score*).

    Returns the number of windows that received a fingerprint candidate.
    """
    if fp is None or fp.match_t_ad is None or len(fp.match_t_ad) == 0:
        return 0

    t_ad = fp.match_t_ad
    offs = (fp.match_t_vid - fp.match_t_ad).astype(np.float64)
    centers = np.array([w.source_center for w in lattice])
    lo = np.searchsorted(t_ad, centers - half_window, side="left")
    hi = np.searchsorted(t_ad, centers + half_window, side="right")

    raw = np.full(len(lattice), np.nan)
    counts = hi - lo
    for i, (a, b) in enumerate(zip(lo, hi)):
        if b - a >= min_matches:
            raw[i] = float(np.median(offs[a:b]))

    # Median-smooth over 5 neighbouring windows: knocks down landmark-grid
    # jitter (~tens of ms) without rounding off genuine edit steps, which
    # survive a running median.
    smoothed = raw.copy()
    for i in np.nonzero(~np.isnan(raw))[0]:
        hood = raw[max(0, i - 2) : i + 3]
        hood = hood[~np.isnan(hood)]
        if len(hood) >= 3:
            smoothed[i] = float(np.median(hood))

    n_augmented = 0
    for i, w in enumerate(lattice):
        if np.isnan(smoothed[i]):
            continue
        if only_weak and any(c.score >= 0.55 and abs(c.offset_sec - smoothed[i]) <= 0.15 for c in w.candidates):
            continue
        score = min(max_score, 0.4 + 0.02 * int(counts[i]))
        w.candidates.append(
            OffsetCandidate(
                offset_sec=float(smoothed[i]),
                score=score,
                peak_sharpness=1.0,
                peak_ratio=1.0,
                source="fingerprint",
            )
        )
        w.candidates.sort(key=lambda c: -c.score)
        n_augmented += 1

    if n_augmented:
        log.info(
            "Fingerprint anchors: %d of %d windows anchored from %d landmark matches",
            n_augmented,
            len(lattice),
            len(t_ad),
        )
    return n_augmented


def _compute_speech_score(
    mel: NDArray,
    mel_hop_sec: float,
    center_sec: float,
    window_sec: float,
    narration_lo: int,
    narration_hi: int,
) -> float:
    """Estimate speech-likeness of a window from mel spectrogram.

    Combines spectral flatness (low = tonal/speech) with narration-band
    energy ratio (speech concentrates 100-4000 Hz).
    """
    n_frames = mel.shape[1]
    frame_start = max(0, int((center_sec - window_sec / 2) / mel_hop_sec))
    frame_end = min(n_frames, int((center_sec + window_sec / 2) / mel_hop_sec))

    if frame_end <= frame_start:
        return 0.0

    window_mel = mel[:, frame_start:frame_end]

    # extract_basic stores mel in dB (power_to_db, ref=track max, so values
    # are <= 0).  Flatness and the band ratio both need linear power; the
    # relative scale from the dB reference cancels out of both.
    power = np.power(10.0, 0.1 * window_mel)

    # Spectral flatness per frame: geometric_mean / arithmetic_mean
    log_mean = np.mean(np.log(power + 1e-10), axis=0)
    geo_mean = np.exp(log_mean)
    arith_mean = np.mean(power, axis=0)
    flatness = np.mean(geo_mean / np.maximum(arith_mean, 1e-10))
    flatness = float(np.clip(flatness, 0.0, 1.0))

    # Narration-band energy ratio
    total_energy = np.sum(power)
    if total_energy < 1e-10:
        return 0.0
    narration_energy = np.sum(power[narration_lo:narration_hi, :])
    narration_ratio = float(narration_energy / total_energy)

    # Combine: low flatness = speech-like, high narration ratio = speech-like
    speech_score = 0.5 * (1.0 - flatness) + 0.5 * narration_ratio
    return float(np.clip(speech_score, 0.0, 1.0))
