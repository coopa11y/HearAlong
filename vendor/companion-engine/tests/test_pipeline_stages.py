"""Phase boundaries that matter for long films and language-specific rendering."""

import weakref
from importlib.metadata import PackageNotFoundError
from pathlib import Path

import numpy as np
import pytest
from hearalong_companion_engine._pipeline import run_pipeline
from hearalong_companion_engine.align.window_match import rank_peaks
from hearalong_companion_engine.config import SyncConfig
from hearalong_companion_engine.models import Anchor
from hearalong_companion_engine.report import plots


def test_analysis_arrays_released_before_full_rate_decode(pipeline_case, monkeypatch):
    """Completed analysis futures must not keep full tracks alive during rendering."""
    from hearalong_companion_engine.features import extract_basic
    from hearalong_companion_engine.media import extract

    samples, features = [], []
    decode = extract.decode_audio
    compute = extract_basic.extract_basic_features

    def tracked_decode(info, **kwargs):
        if kwargs.get("sample_fmt") == "f32":
            assert len(samples) == len(features) == 2
            assert all(ref() is None for ref in samples + features)
            return decode(info, **kwargs)
        result = decode(info, **kwargs)
        samples.append(weakref.ref(result))
        return result

    def tracked_features(*args, **kwargs):
        result = compute(*args, **kwargs)
        features.append(weakref.ref(result.mel))
        return result

    monkeypatch.setattr(extract, "decode_audio", tracked_decode)
    monkeypatch.setattr(extract_basic, "extract_basic_features", tracked_features)
    pipeline_case.run(mux=True)
    assert pipeline_case.rendered is not None


@pytest.mark.parametrize("pillow", [None, "13.0.0", "13.1.0rc1", "13.1.0"])
def test_debug_run_without_mux_keeps_diagnostics_with_or_without_plots(
    pipeline_case, monkeypatch, tmp_path, caplog, pillow
):
    def installed_version(name):
        if pillow is None:
            raise PackageNotFoundError(name)
        return {"matplotlib": "3.11.2", "Pillow": pillow}[name]

    monkeypatch.setattr(plots, "version", installed_version)
    plotted = []
    monkeypatch.setattr(
        "hearalong_companion_engine.report.plots.plot_features",
        lambda video, companion, path: plotted.append((video.sr, companion.sr)),
    )
    monkeypatch.setattr("hearalong_companion_engine.report.plots.plot_anchors", lambda *args: None)
    debug = tmp_path / "debug"
    report_path = debug / "report.json"
    report = run_pipeline(
        video_path=Path("video.mkv"),
        ad_path=Path("ad.wav"),
        output_path=None,
        debug_dir=debug,
        report_path=report_path,
        config=SyncConfig(mode="offset", analysis_sr=pipeline_case.sr, fingerprint=False, device="cpu"),
        mux=False,
    )
    assert report.output_path is None and pipeline_case.rendered is None
    assert report_path.is_file()
    if pillow == "13.1.0":
        assert plotted == [(pipeline_case.sr, pipeline_case.sr)]
        assert "Skipping PNG plots" not in caplog.text
    else:
        assert not plotted
        assert "Pillow 13.1 or newer" in caplog.text
    assert {path.name for path in debug.glob("*.wav")} == {
        "video_audio.wav",
        "ad_audio.wav",
        "ad_audio_hq.wav",
        "synced_ad.wav",
    }
    assert {path.name for path in debug.glob("*.csv")} == {
        "video_rms.csv",
        "video_onset.csv",
        "ad_rms.csv",
        "ad_onset.csv",
    }


def test_drift_uses_intercept_and_measured_anchor_orientation(pipeline_case, monkeypatch):
    anchors = [Anchor(source_time=t + 0.5, target_time=t, score=0.95, window=2) for t in (2, 6, 10)]
    monkeypatch.setattr(
        "hearalong_companion_engine.align.drift.estimate_drift", lambda *args, **kwargs: (500.0, 0.95, anchors, 0.5)
    )
    report = pipeline_case.run(mode="auto", offset_adjust=0.25)
    assert report.mode == "drift"
    assert report.segments[0].offset == pytest.approx(0.75)
    assert report.segments[0].stretch == pytest.approx(1.0005)
    assert report.anchors[0].source_time == 2
    assert report.anchors[0].target_time == pytest.approx(2.75)


def test_subsample_peak_ranking_keeps_boundary_and_score_rules():
    options = {
        "search_start": 0,
        "win_samples": 4,
        "sec_per_sample": 0.5,
        "ad_center_sec": 1,
        "max_candidates": 2,
        "min_score": 0.3,
    }
    assert not rank_peaks(np.array([0.1, 0.2]), **options)
    assert rank_peaks(np.array([0.5, 0.2]), **options)[0].offset_sec == 0
    peaks = rank_peaks(np.array([0.0, 0.8, 0.4, 0.0, 0.5, 0.0]), **options)
    assert len(peaks) == 2
    assert peaks[0].offset_sec == pytest.approx((1 + 1 / 6) * 0.5)
    assert peaks[0].score == pytest.approx(0.8 + 0.1 / 6)
    assert peaks[1].peak_ratio == pytest.approx(0.5 / 0.8)
