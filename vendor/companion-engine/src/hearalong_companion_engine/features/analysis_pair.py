"""Probe, decode and cache the two analysis streams, not the full-rate output."""

from __future__ import annotations

import logging
from concurrent import futures
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.hardware import worker_initializer
from hearalong_companion_engine.models import FeatureBundle, MediaInfo, StreamInfo
from hearalong_companion_engine.utils.tempdir import WorkDir

if TYPE_CHECKING:
    from numpy.typing import NDArray

log = logging.getLogger("hearalong_companion_engine")


@dataclass(frozen=True)
class Source:
    path: Path
    info: MediaInfo
    index: int | None


@dataclass(frozen=True)
class Sources:
    video: Source
    companion: Source
    original_audio: StreamInfo | None
    sample_rate: int
    expected_duration: float | None


@dataclass
class AnalysisPair:
    """Transient samples and features. Nothing here should survive into HQ decoding."""

    y_vid: NDArray
    y_ad: NDArray
    vid_feat: FeatureBundle
    ad_feat: FeatureBundle
    sr: int

    @property
    def video_duration(self) -> float:
        return len(self.y_vid) / self.sr

    @property
    def ad_duration(self) -> float:
        return len(self.y_ad) / self.sr


def select_sources(video_path: Path, ad_path: Path, config: SyncConfig) -> Sources:
    from hearalong_companion_engine.features.analysis_audio import ad_analysis_stream
    from hearalong_companion_engine.media.probe import probe

    log.info("Step 1/12: Probing inputs")
    video_info = probe(video_path)
    ad_info = probe(ad_path)

    if not video_info.audio_streams:
        raise ValueError(f"No audio streams in video file: {video_path}")
    if not ad_info.audio_streams:
        raise ValueError(f"No audio streams in AD file: {ad_path}")

    ad_stream_index = ad_analysis_stream(ad_info, config)
    ad_stream = next((s for s in ad_info.audio_streams if s.index == ad_stream_index), ad_info.audio_streams[0])
    ad_hq_sr = ad_stream.sample_rate or config.output_sr
    if ad_stream_index is not None:
        log.info(
            "AD audio: stream %d (lang=%s, %s)",
            ad_stream.index,
            ad_stream.language or "untagged",
            ad_stream.title or "untitled",
        )

    # On multi-audio sources, analyze the stream matching the AD language
    # rather than blindly the first — dual-audio releases often put a dub
    # first, and correlating the AD against a dub only matches on the
    # shared music/effects bed.
    vid_audio_index: int | None = None
    original_audio = None
    if config.prepare_audio or len(video_info.audio_streams) > 1:
        from hearalong_companion_engine.media.prep import pick_audio_stream

        picked = pick_audio_stream(video_info, language=config.ad_language, strict=config.prepare_audio)
        if config.prepare_audio:
            tag = (picked.language or "").lower()
            if config.ad_language and tag not in {"", "und"} and tag[:2] != config.ad_language.lower()[:2]:
                raise ValueError(f"Requested {config.ad_language!r} audio, but {video_path.name} provides {tag!r}")
            original_audio = picked
        vid_audio_index = picked.index
        log.info(
            "Analysis audio: stream %d (lang=%s, %d ch)",
            picked.index,
            picked.language or "untagged",
            picked.channels or 0,
        )
    return Sources(
        Source(video_path, video_info, vid_audio_index),
        Source(ad_path, ad_info, ad_stream_index),
        original_audio,
        ad_hq_sr,
        ad_stream.duration or ad_info.duration,
    )


def _decode_pair(inputs, config, threads, cache, debug):
    from hearalong_companion_engine.cache import content_key
    from hearalong_companion_engine.features.analysis_audio import analysis_cache_options, decode_analysis_audio
    from hearalong_companion_engine.features.preprocess import preprocess
    from hearalong_companion_engine.rebuild.export import export_wav

    log.info("Step 2/12: Decoding analysis audio")
    source_keys = [None, None]
    source_options = [None, None]
    cached_audio = [None, None]
    if cache is not None:
        for index, source in enumerate(inputs):
            if source.path.is_file():
                source_options[index] = analysis_cache_options(source.index, config)
                source_keys[index] = content_key(source.path, source_options[index])
                artifact = cache.get(source_keys[index])
                if artifact is not None and set(artifact) == {"audio"} and artifact["audio"].ndim == 1:
                    cached_audio[index] = artifact["audio"]
                    log.info("Analysis audio cache hit: %s", source.path.name)

    # Run independent uncached extractions in parallel.
    pair_workers = min(2, threads)
    extraction_threads = max(1, threads // pair_workers)
    with futures.ThreadPoolExecutor(max_workers=pair_workers, initializer=worker_initializer(threads)) as pool:
        jobs = {
            index: pool.submit(decode_analysis_audio, source.info, source.index, config, threads=extraction_threads)
            for index, source in enumerate(inputs)
            if cached_audio[index] is None
        }
        decoded = {index: job.result() for index, job in jobs.items()}
    del jobs  # finished futures would keep the decoded audio alive

    log.info("Step 3/12: Preprocessing audio")
    # trim_silence=False: trimming removes different amounts of leading
    # silence from each track, destroying the timing relationship needed
    # for offset/drift estimation.
    sr = config.analysis_sr
    for index, name in enumerate(("video_audio.wav", "ad_audio.wav")):
        if index not in decoded:
            continue
        if debug:
            export_wav(decoded[index], sr, debug.child(name))
        audio = preprocess(decoded.pop(index), sr, highpass_hz=config.highpass_hz, trim_silence=False)
        cached_audio[index] = audio
        if cache is not None and source_keys[index] is not None:
            if content_key(inputs[index].path, source_options[index]) != source_keys[index]:
                raise RuntimeError(f"Source changed during analysis decode: {inputs[index].path}")
            cache.put(source_keys[index], {"audio": audio})
    return cached_audio, source_keys


def _valid_features(artifact, config: SyncConfig) -> bool:
    return (
        artifact is not None
        and set(artifact) == {"rms", "onset", "mel", "mfcc"}
        and artifact["rms"].ndim == artifact["onset"].ndim == 1
        and artifact["mel"].ndim == artifact["mfcc"].ndim == 2
        and artifact["rms"].shape == artifact["onset"].shape
        and artifact["mel"].shape == (config.n_mels, len(artifact["rms"]))
        and artifact["mfcc"].shape == (config.n_mfcc, len(artifact["rms"]))
    )


def extract_features(y, config, cache=None, source_key=None, name=None) -> FeatureBundle:
    from hearalong_companion_engine.cache import derived_key
    from hearalong_companion_engine.features.extract_basic import extract_basic_features

    sr = config.analysis_sr
    feat_kwargs = {
        "hop_length": config.hop_length,
        "n_fft": config.n_fft,
        "n_mels": config.n_mels,
        "n_mfcc": config.n_mfcc,
    }
    key = derived_key(source_key, {"kind": "basic-features", **feat_kwargs}) if source_key else None
    artifact = cache.get(key) if cache is not None and key else None
    if _valid_features(artifact, config):
        log.info("Basic feature cache hit: %s", name)
        return FeatureBundle(sr=sr, hop_length=config.hop_length, duration=len(y) / sr, **artifact)
    result = extract_basic_features(y, sr, **feat_kwargs)
    if cache is not None and key:
        cache.put(key, {name: getattr(result, name) for name in ("rms", "onset", "mel", "mfcc")})
    return result


def analyze_sources(sources: Sources, config: SyncConfig, threads: int, debug: WorkDir | None) -> AnalysisPair:
    from hearalong_companion_engine.cache import default_cache

    # Explicit debug runs always materialize all requested diagnostic WAVs.
    cache = default_cache() if debug is None else None
    inputs = (sources.video, sources.companion)
    audio, keys = _decode_pair(inputs, config, threads, cache, debug)
    log.info("Step 4/12: Computing features")
    # Video and AD features are independent; librosa's FFT/BLAS work
    # releases the GIL, so two threads cut this step roughly in half.
    with futures.ThreadPoolExecutor(max_workers=min(2, threads), initializer=worker_initializer(threads)) as pool:
        jobs = [
            pool.submit(extract_features, audio[i], config, cache, keys[i], source.path.name)
            for i, source in enumerate(inputs)
        ]
        vid_feat, ad_feat = (job.result() for job in jobs)
    if debug:
        _save_debug_features(vid_feat, ad_feat, debug)
    return AnalysisPair(*audio, vid_feat, ad_feat, config.analysis_sr)


def _save_debug_features(vid_feat, ad_feat, workdir: WorkDir) -> None:
    """Dump feature CSVs for debugging."""
    import csv

    for name, feat in [("video", vid_feat), ("ad", ad_feat)]:
        # RMS CSV
        rms_path = workdir.child(f"{name}_rms.csv")
        with open(rms_path, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["frame", "time", "rms"])
            spf = feat.hop_length / feat.sr
            for i, v in enumerate(feat.rms):
                w.writerow([i, f"{i * spf:.4f}", f"{v:.6f}"])

        # Onset CSV
        onset_path = workdir.child(f"{name}_onset.csv")
        with open(onset_path, "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["frame", "time", "onset"])
            spf = feat.hop_length / feat.sr
            for i, v in enumerate(feat.onset):
                w.writerow([i, f"{i * spf:.4f}", f"{v:.6f}"])
