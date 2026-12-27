"""Shared rendering, batch and calibration fixtures."""

from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from pipeline_fixture import pipeline_case
from season_fixture import season

__all__ = ["pipeline_case", "season"]


@pytest.fixture(scope="session")
def recorded_speech():
    path = Path(__file__).parent / "fixtures" / "speech.ogg"
    if not path.is_file():
        pytest.fail(f"Missing required calibration audio: {path}. Restore tests/fixtures from the checkout.")
    speech, rate = sf.read(path, dtype="float32")
    assert rate == 16000 and speech.shape == (120 * rate,), "Unexpected calibration recording"
    return speech, rate


@pytest.fixture(scope="session")
def full_pair(recorded_speech):
    speech, rate = recorded_speech
    # The primary mix is 13 ms later than the companion.
    programme = speech[: 90 * rate].copy()
    # A quiet continuous bed keeps short speech pauses from becoming silent cuts.
    programme += np.random.default_rng(815).normal(0, 0.0015, len(programme))
    primary = np.zeros_like(programme)
    lag = round(0.013 * rate)
    primary[lag:] = programme[:-lag]
    companion = 0.8 * programme
    narration = speech[90 * rate :]
    companion[8 * rate : 16 * rate] += 0.4 * narration[: 8 * rate]
    companion[65 * rate : 87 * rate] += 4 * narration[8 * rate :]
    return primary, companion, rate


@pytest.fixture(scope="session")
def real_pair(full_pair):
    main, companion, rate = full_pair
    return main[: 60 * rate], companion[: 60 * rate], rate
