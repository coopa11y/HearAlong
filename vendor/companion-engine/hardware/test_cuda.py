"""Opt-in parity checks on real hardware. CUDA initialization and execution must succeed."""

import numpy as np
import pytest
from hearalong_companion_engine.align.candidate_lattice import build_candidate_lattice
from hearalong_companion_engine.align.drift import _local_offset
from hearalong_companion_engine.align.global_offset import _norm_cross_correlation, _raw_audio_offset
from hearalong_companion_engine.compute import CorrelationBackend, CudaBackendError
from hearalong_companion_engine.models import FeatureBundle


@pytest.fixture
def gpu():
    try:
        backend = CorrelationBackend("cuda")
    except CudaBackendError as exc:
        pytest.fail(
            f"Real CUDA checks require an NVIDIA GPU, compatible driver and the engine's cuda extra. {exc}",
            pytrace=False,
        )
    with backend:
        yield backend
        assert backend.cpu_calls == 0, "CUDA checks must not fall back to CPU"


@pytest.mark.parametrize("sizes", [(97, 13), (53, 53), (300001, 32000)])
def test_real_cuda_matches_cpu_float64_and_peak(gpu, sizes):
    rng = np.random.default_rng(103)
    region = rng.normal(size=sizes[0])
    start = (sizes[0] - sizes[1]) // 3
    template = region[start : start + sizes[1]].copy()
    actual = gpu.normalized_correlation(region, template)
    with CorrelationBackend("cpu") as cpu:
        expected = cpu.normalized_correlation(region, template)
    np.testing.assert_allclose(actual, expected, atol=2e-12, rtol=2e-9)
    assert np.argmax(actual) == start
    assert actual.dtype == np.float64
    assert gpu.gpu_calls == 1


def test_cuda_global_and_local_offsets_preserve_delay(gpu):
    video = np.random.default_rng(73).normal(size=16000)
    ad = np.concatenate((np.zeros(125), video[:-125]))
    offset, confidence, windows = _raw_audio_offset(video, ad, 100, 5.0, compute=gpu)
    assert offset == pytest.approx(-1.25, abs=0.0001)
    assert confidence > 0.99
    assert len(windows) == 5
    anchor = _local_offset(video, ad, 80.0, 0.01, 30.0, 5.0, compute=gpu)
    assert anchor.target_time - anchor.source_time == pytest.approx(1.25, abs=0.0001)
    assert anchor.score > 0.99
    corr = _norm_cross_correlation(video, ad, 200, compute=gpu)
    assert int(np.argmax(corr)) - 200 == -125
    assert gpu.gpu_calls == 7


def test_lattice_cuda_preserves_multiband_candidates_and_window_order(gpu):
    sr = 4000
    rng = np.random.default_rng(90)
    video = rng.normal(size=sr * 40).astype(np.float32)
    ad = np.concatenate((np.zeros(sr, np.float32), video[:-sr]))
    features = FeatureBundle(
        sr=sr,
        hop_length=100,
        duration=40.0,
        rms=np.ones(1600),
        onset=np.ones(1600),
        mel=np.zeros((40, 1600)),
        mfcc=np.zeros((13, 1600)),
    )
    options = {"y_vid": video, "y_ad": ad, "audio_sr": sr, "search_radius_sec": 5.0, "step_sec": 4.0}
    with CorrelationBackend("cpu") as cpu:
        expected = build_candidate_lattice(features, features, compute=cpu, **options)
        assert cpu.cpu_calls >= len(expected)
    progress = []
    actual = build_candidate_lattice(
        features,
        features,
        compute=gpu,
        on_progress=lambda done, total: progress.append((done, total)),
        **options,
    )
    assert len(actual) == len(expected)
    assert [w.source_center for w in actual] == sorted(w.source_center for w in actual)
    assert progress[-1] == (len(actual), len(actual))
    for a, b in zip(actual, expected, strict=True):
        assert len(a.candidates) == len(b.candidates)
        np.testing.assert_allclose(
            [(c.offset_sec, c.score, c.peak_sharpness, c.peak_ratio) for c in a.candidates],
            [(c.offset_sec, c.score, c.peak_sharpness, c.peak_ratio) for c in b.candidates],
            rtol=1e-8,
            atol=1e-9,
        )
    assert actual[3].candidates[0].offset_sec == pytest.approx(-1.0, abs=0.001)
    assert gpu.gpu_calls >= len(actual)
