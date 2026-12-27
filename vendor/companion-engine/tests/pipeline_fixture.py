"""Shared pipeline case with deterministic decoding and alignment."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest
from hearalong_companion_engine._pipeline import run_pipeline
from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.models import (
    Anchor,
    FeatureBundle,
    MediaInfo,
    StreamInfo,
    WarpPath,
    WarpPoint,
)
from scipy.interpolate import PchipInterpolator


@pytest.fixture
def pipeline_case(monkeypatch, tmp_path):
    """Keep file I/O and matching deterministic; exercise pipeline/map/render."""
    monkeypatch.chdir(tmp_path)
    sr = 8000
    duration = 12.0
    source = np.zeros(int(duration * sr), dtype=np.float32)
    # A balanced pulse gives an exact timestamp without DC-normalization noise.
    source[3 * sr] = 0.6
    source[3 * sr + 1] = -0.6
    state = SimpleNamespace(
        sr=sr,
        duration=duration,
        source=source,
        offset=0.0,
        extractions=[],
        rendered=None,
        anchor_calls=0,
        lattice=[],
    )

    def fake_probe(path):
        return MediaInfo(
            path=str(path),
            duration=duration,
            audio_streams=[StreamInfo(index=0, codec_type="audio", sample_rate=sr)],
        )

    def fake_decode_audio(info, **kwargs):
        state.extractions.append((Path(info.path).name, kwargs.copy()))
        return source.copy()

    def fake_features(y, sr, **kwargs):
        return FeatureBundle(
            sr=sr,
            hop_length=512,
            duration=len(y) / sr,
            rms=np.zeros(8),
            onset=np.zeros(8),
            mel=np.zeros((2, 8)),
            mfcc=np.zeros((2, 8)),
        )

    def fake_anchors(*args, **kwargs):
        state.anchor_calls += 1
        return [Anchor(source_time=t, target_time=t + state.offset, score=0.9, window=2.0) for t in (2.0, 6.0, 10.0)]

    def fake_decode(*args, **kwargs):
        return [
            WarpPoint(source_time=t, target_time=t + state.offset, confidence=0.8) for t in (2.0, 4.0, 6.0, 8.0, 10.0)
        ], 0.0

    def fake_fit(points, ad_duration, video_duration, **kwargs):
        fn = PchipInterpolator([0.0, ad_duration], [state.offset, ad_duration + state.offset])
        path = WarpPath(points=points, anchor_points=points, n_segments=1, mean_confidence=0.8)
        return [fn], [(0.0, ad_duration)], path

    def fake_mux(video_path, y, sr, output_path, **kwargs):
        state.rendered = y.copy()
        state.original_audio = kwargs.get("original_audio")

    monkeypatch.setattr("hearalong_companion_engine.media.probe.probe", fake_probe)
    monkeypatch.setattr("hearalong_companion_engine.media.extract.decode_audio", fake_decode_audio)
    monkeypatch.setattr("hearalong_companion_engine.features.preprocess.preprocess", lambda y, *a, **kw: y)
    monkeypatch.setattr("hearalong_companion_engine.features.extract_basic.extract_basic_features", fake_features)
    monkeypatch.setattr(
        "hearalong_companion_engine.align.global_offset.estimate_global_offset",
        lambda *a, **kw: (state.offset, 0.95, [state.offset]),
    )
    monkeypatch.setattr(
        "hearalong_companion_engine.align.drift.estimate_drift", lambda *a, **kw: (0.0, 0.0, [], state.offset)
    )
    monkeypatch.setattr("hearalong_companion_engine.align.anchors.find_anchors", fake_anchors)
    monkeypatch.setattr(
        "hearalong_companion_engine.align.candidate_lattice.build_candidate_lattice", lambda *a, **kw: state.lattice
    )
    monkeypatch.setattr("hearalong_companion_engine.align.warp_decode.decode_warp_path", fake_decode)
    monkeypatch.setattr("hearalong_companion_engine.align.warp_fit.fit_warp_function", fake_fit)
    monkeypatch.setattr("hearalong_companion_engine.media.mux.mux_ad_track", fake_mux)
    monkeypatch.setattr("hearalong_companion_engine.report.json_report.print_summary", lambda report, **kwargs: None)

    def run(mode="offset", *, mux=False, offset_adjust=0.0, report_path=None, prepare_audio=False, fingerprint=False):
        return run_pipeline(
            video_path=Path("video.mkv"),
            ad_path=Path("ad.wav"),
            output_path=Path("synced.mkv") if mux else None,
            report_path=report_path,
            config=SyncConfig(
                mode=mode,
                analysis_sr=sr,
                fingerprint=fingerprint,
                speed_detect=False,
                offset_adjust=offset_adjust,
                device="cpu",
                prepare_audio=prepare_audio,
            ),
            mux=mux,
        )

    state.run = run
    return state
