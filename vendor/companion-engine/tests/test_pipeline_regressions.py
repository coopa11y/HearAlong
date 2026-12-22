"""Pipeline regressions with deterministic alignment and real audio rendering."""

from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest
from hearalong_companion_engine.models import Anchor, CandidateWindow, OffsetCandidate


def test_analyze_skips_unused_hq_decode(pipeline_case):
    case = pipeline_case
    case.run()
    assert len(case.extractions) == 2
    assert all(kwargs.get("sample_fmt", "s16") != "f32" for _, kwargs in case.extractions)


def test_negative_offset_rebuild_trims_source_before_video_start(pipeline_case):
    case = pipeline_case
    case.offset = -2.0
    report = case.run(mux=True)
    assert report.mode == "offset"
    assert case.rendered.shape[-1] == int(case.duration * case.sr)
    assert np.argmax(case.rendered) == case.sr, "AD source 3 s must play at video 1 s"
    assert np.count_nonzero(case.rendered[10 * case.sr :]) == 0


def test_forced_warp_starved_lattice_uses_piecewise_fallback(pipeline_case):
    case = pipeline_case
    report = case.run("warp")
    assert case.anchor_calls == 1
    assert report.mode == "piecewise"
    assert report.segments


def test_warp_report_retains_a_replayable_fit_and_vetting_evidence(pipeline_case):
    case = pipeline_case
    case.lattice = [
        CandidateWindow(
            source_center=t,
            speech_score=0,
            energy=1,
            candidates=[OffsetCandidate(offset_sec=0, score=0.9, peak_sharpness=1, peak_ratio=2)],
        )
        for t in (2.0, 6.0, 10.0)
    ]
    report = case.run("warp", offset_adjust=0.25)
    debug = report.timing_debug
    assert debug["pre_vetting_path"]
    assert debug["post_vetting_path"]
    assert debug["segment_ranges"] == [[0, case.duration]]
    from scipy.interpolate import PPoly

    restored = PPoly(np.array(debug["fitted_pchip"][0]["c"]), np.array(debug["fitted_pchip"][0]["x"]))
    assert float(restored(3)) == pytest.approx(3.25)


def test_failed_identity_keeps_report_without_rendering_media(pipeline_case, monkeypatch, tmp_path):
    from hearalong_companion_engine.align.fingerprint import FingerprintResult

    monkeypatch.setattr(
        "hearalong_companion_engine.align.fingerprint.fingerprint_align", lambda *a: FingerprintResult()
    )
    monkeypatch.setattr(
        "hearalong_companion_engine.quality.assess_content_identity",
        lambda *a, **kw: {"status": "fail", "reasons": ["Shared intro only"]},
    )
    report_path = tmp_path / "needs-review.json"
    report = pipeline_case.run(mux=True, fingerprint=True, report_path=report_path)
    assert report_path.exists()
    assert report.identity_check["status"] == "fail"
    assert report.output_path is None
    assert pipeline_case.rendered is None
    assert len(pipeline_case.extractions) == 2


def test_pipeline_fills_one_local_gap_despite_high_global_coverage(pipeline_case, monkeypatch):
    from hearalong_companion_engine.align.fingerprint import FingerprintResult, FingerprintSpan

    times = np.arange(0.01, 11.99, 0.01, dtype=np.float32)
    fp = FingerprintResult(spans=[FingerprintSpan(0, 12, 0, len(times))], match_t_ad=times, match_t_vid=times.copy())
    monkeypatch.setattr("hearalong_companion_engine.align.fingerprint.fingerprint_align", lambda *a: fp)
    case = pipeline_case
    case.lattice = [
        CandidateWindow(
            source_center=float(t),
            speech_score=0.5,
            energy=1,
            candidates=[] if t == 6 else [OffsetCandidate(offset_sec=0, score=0.9, peak_sharpness=2, peak_ratio=2)],
        )
        for t in range(1, 12)
    ]
    report = case.run("warp", fingerprint=True)
    assert report.fp_anchor_windows == 1
    assert len(case.lattice[5].candidates) == 1


@pytest.mark.parametrize("mode", ["offset", "piecewise", "warp"])
@pytest.mark.parametrize("adjust", [1.25, -1.25])
def test_manual_offset_moves_rendered_audio_in_each_mode(pipeline_case, mode, adjust):
    case = pipeline_case
    case.lattice = [
        CandidateWindow(
            source_center=t,
            speech_score=0.0,
            energy=1.0,
            candidates=[OffsetCandidate(offset_sec=0.0, score=0.9, peak_sharpness=1.0, peak_ratio=2.0)],
        )
        for t in (2.0, 6.0, 10.0)
    ]
    case.run(mode, mux=True, offset_adjust=adjust)
    assert np.argmax(case.rendered) == round((3.0 + adjust) * case.sr)


def test_unreliable_drift_cannot_override_reliable_global_offset(pipeline_case, monkeypatch):
    case = pipeline_case
    weak_anchors = [Anchor(source_time=t, target_time=t + 4.0, score=0.25, window=2.0) for t in (2.0, 6.0, 10.0)]
    monkeypatch.setattr(
        "hearalong_companion_engine.align.drift.estimate_drift",
        lambda *args, **kwargs: (10000.0, 0.05, weak_anchors, 5.0),
    )
    report = case.run("auto", mux=True)
    assert report.mode == "offset"
    assert report.segments[0].stretch == 1.0
    assert report.segments[0].offset == 0.0
    assert np.argmax(case.rendered) == 3 * case.sr


def test_report_cannot_overwrite_input_before_decoding(pipeline_case):
    case = pipeline_case
    with pytest.raises(ValueError, match="overwrite"):
        case.run(report_path=Path("ad.wav"))
    assert not case.extractions


def test_failed_publication_keeps_report_with_local_media(pipeline_case, monkeypatch, tmp_path):
    import json

    from hearalong_companion_engine.media.output import OutputPublicationError

    local_media = tmp_path / "retained.mkv"
    local_media.write_bytes(b"completed media")

    def cannot_publish(*args, **kwargs):
        raise OutputPublicationError(local_media, Path("unavailable/output.mkv"), OSError("share offline"))

    monkeypatch.setattr("hearalong_companion_engine.media.mux.mux_ad_track", cannot_publish)
    with pytest.raises(OutputPublicationError):
        pipeline_case.run(mux=True)
    report = json.loads(local_media.with_suffix(".report.json").read_text(encoding="utf-8"))
    assert report["output_path"] == str(local_media)
    assert "share offline" in " ".join(report["warnings"])
    assert local_media.read_bytes() == b"completed media"
