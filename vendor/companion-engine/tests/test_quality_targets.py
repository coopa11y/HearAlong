"""Short off-time matches must survive as QC targets after alignment filtering."""

import numpy as np
import pytest


@pytest.fixture(scope="module")
def fingerprint_pair(real_pair):
    from hearalong_companion_engine.align.fingerprint import _landmarks

    main, ad, rate = real_pair
    return main, ad, rate, _landmarks(main, rate)


def test_real_two_second_shift_produces_a_narrow_independently_verifiable_target(fingerprint_pair):
    from hearalong_companion_engine.align.fingerprint import _landmarks, _match, _offset_spans
    from hearalong_companion_engine.quality import _waveform_window
    from hearalong_companion_engine.quality_targets import raw_offset_windows

    main, ad, rate, (main_hashes, main_times) = fingerprint_pair
    wrong = ad.copy()
    wrong[42 * rate : 44 * rate] = ad[round(41.2 * rate) : round(43.2 * rate)]
    hashes, times = _landmarks(wrong, rate)
    raw_ad, raw_main = _match(main_hashes, main_times, hashes, times)
    retained = _offset_spans(raw_ad, raw_main, 60)
    # The old alignment inlier filter removes every real -.8-second vote here.
    assert not np.any((retained.match_t_ad >= 42) & (retained.match_t_ad < 44))
    targets = raw_offset_windows(raw_ad, raw_main, 60)
    local = [w for w in targets if w["start_sec"] < 44 and w["end_sec"] > 42]
    assert local
    assert all(w["end_sec"] - w["start_sec"] <= 4 for w in local)
    measurements = [_waveform_window(main, wrong, rate, w["start_sec"], w["end_sec"]) for w in local]
    assert any(m["status"] == "strong" and m["lag_sec"] == pytest.approx(-0.787, abs=0.04) for m in measurements)


def test_real_aligned_description_does_not_gain_spurious_error_targets(fingerprint_pair):
    from hearalong_companion_engine.align.fingerprint import _landmarks, _match
    from hearalong_companion_engine.quality_targets import raw_offset_windows

    _, ad, rate, (main_hashes, main_times) = fingerprint_pair
    hashes, times = _landmarks(ad, rate)
    raw_ad, raw_main = _match(main_hashes, main_times, hashes, times)
    assert raw_offset_windows(raw_ad, raw_main, 60) == []


@pytest.mark.parametrize("delay", [0.6, 1.0, 1.5, 3.0])
def test_four_second_errors_still_get_local_targets_and_independent_measurements(delay):
    from hearalong_companion_engine.quality import _waveform_window
    from hearalong_companion_engine.quality_targets import raw_offset_windows

    rate = 4000
    main = np.random.default_rng(902).normal(scale=0.1, size=240 * rate)
    ad = main.copy()
    ad[103 * rate : 107 * rate] = main[round((103 - delay) * rate) : round((107 - delay) * rate)]
    times = np.arange(0.1, 240, 0.1)
    offsets = np.where((times >= 103) & (times < 107), -delay, 0)
    targets = raw_offset_windows(times, times + offsets, 240)
    assert targets
    measurements = [
        _waveform_window(main, ad, rate, row["start_sec"], row["end_sec"], search_radius_sec=4) for row in targets
    ]
    assert any(m["status"] == "strong" and abs(m["lag_sec"]) > 0.15 for m in measurements)


def test_naturally_sparse_zero_offset_support_does_not_expand_the_probe_queue():
    from hearalong_companion_engine.quality_targets import raw_offset_windows

    times = np.arange(0.1, 120, 1.8)
    assert raw_offset_windows(times, times.copy(), 120) == []


def test_scattered_coincidences_and_repeated_votes_at_one_time_are_not_targets():
    from hearalong_companion_engine.quality_targets import raw_offset_windows

    times = np.arange(0.1, 120, 0.1)
    offsets = np.zeros(len(times))
    offsets[::17] = 9.0
    times = np.r_[times, np.full(80, 43.0)]
    offsets = np.r_[offsets, np.full(80, -1.0)]
    assert raw_offset_windows(times, times + offsets, 120) == []


def test_a_long_coherent_error_needs_few_bounded_probes_not_a_full_sliding_scan():
    from hearalong_companion_engine.quality_targets import raw_offset_windows

    times = np.arange(0.1, 600, 0.1)
    targets = raw_offset_windows(times, times + 20, 600)
    assert 1 <= len(targets) <= 3
    assert all(w["end_sec"] - w["start_sec"] <= 4 for w in targets)
    assert targets[0]["start_sec"] < 5
    assert targets[-1]["end_sec"] > 595


def test_opposite_offsets_are_not_merged_and_pairs_are_sorted_internally():
    from hearalong_companion_engine.quality_targets import raw_offset_windows

    times = np.arange(0, 12, 0.1)
    offsets = np.where(times < 6, -0.8, 0.8)
    targets = raw_offset_windows(times[::-1], (times + offsets)[::-1], 12)
    assert {round(w["suspected_offset_sec"], 1) for w in targets} == {-0.8, 0.8}
    assert all(w["reasons"] == ["raw_nonzero_fingerprint_cluster"] for w in targets)
