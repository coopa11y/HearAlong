"""Probe metadata shared by preparation and independent retirement checks."""

import math


def av_duration(metadata: dict) -> float:
    try:
        duration = float(metadata["format"]["duration"])
    except (KeyError, TypeError, ValueError) as error:
        raise RuntimeError("The decoder did not report a valid timeline.") from error
    if not math.isfinite(duration) or not 0 < duration <= 86_400:
        raise RuntimeError("The decoder did not report a valid timeline.")
    return duration


def verify_full_timeline(metadata: dict, expected_seconds: float) -> None:
    # A padded ending still has the full presentation timeline.
    if (
        not math.isfinite(expected_seconds)
        or expected_seconds <= 0
        or abs(av_duration(metadata) - expected_seconds) > 0.35
    ):
        raise RuntimeError("The replacement does not cover the primary timeline.")


def verify_audio_timeline(metadata: dict, expected_seconds: float) -> None:
    streams = metadata.get("streams")
    if (
        not isinstance(streams, list)
        or len(streams) != 1
        or not isinstance(streams[0], dict)
        or streams[0].get("codec_type") != "audio"
    ):
        raise RuntimeError("The replacement must contain exactly one audio stream and no other streams.")
    verify_full_timeline(metadata, expected_seconds)
    stream = streams[0]
    start = stream.get("start_time")
    if start not in (None, "N/A"):
        start_seconds = float(start)
        if not math.isfinite(start_seconds) or abs(start_seconds) > 0.35:
            raise RuntimeError("The replacement audio does not begin with the primary timeline.")
    duration = stream.get("duration")
    if duration not in (None, "N/A"):
        verify_full_timeline({"format": {"duration": duration}}, expected_seconds)
