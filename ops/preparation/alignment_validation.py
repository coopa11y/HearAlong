"""Validate companion-alignment evidence without invoking the engine or touching artifacts."""

import math

from ending_policy import ending_cutoff
from preparation_errors import PreparationDeferred, PreparationError


class LowConfidence(PreparationError):
    """A different timing model may produce stronger evidence."""


class MissingSpan(PreparationError):
    """Only a bounded terminal gap may qualify for a second analysis."""


def substantial_unmatched_spans(report: dict[str, object]) -> list[tuple[float, float]]:
    unmatched = report.get("fingerprint_unmatched")
    spans: list[tuple[float, float]] = []
    if (
        isinstance(unmatched, list)
        and len(unmatched) == 2
        and all(isinstance(value, (int, float)) for value in unmatched)
    ):
        spans = [(float(unmatched[0]), float(unmatched[1]))]
    elif isinstance(unmatched, list):
        for value in unmatched:
            if isinstance(value, list) and len(value) == 2 and all(isinstance(item, (int, float)) for item in value):
                spans.append((float(value[0]), float(value[1])))
    return [(start, end) for start, end in spans if end - start > 30]


def equal_runtime_terminal_candidate(
    spans: list[tuple[float, float]],
    video_duration: float | None,
    companion_duration: float | None,
) -> bool:
    return (
        len(spans) == 1
        and video_duration is not None
        and companion_duration is not None
        and abs(video_duration - companion_duration) <= 2
        and companion_duration - spans[0][1] <= 2
        and spans[0][1] - spans[0][0] <= 180
    )


def validate_alignment_report(
    report: dict[str, object],
    minimum_confidence: float,
    video_duration: float | None = None,
    companion_duration: float | None = None,
    ending_after_percent: float | dict | str | None = None,
) -> float:
    confidence = float(report.get("confidence", 0))
    identity = report.get("identity_check", {})
    if not math.isfinite(confidence) or confidence < minimum_confidence:
        raise LowConfidence(f"Alignment confidence {confidence:.3f} is below {minimum_confidence:.3f}.")
    if not isinstance(identity, dict) or identity.get("status") != "pass":
        raise PreparationError("The alignment engine could not verify matching content.")
    residual = report.get("fp_residual_p95_ms")
    if residual is not None and (not math.isfinite(float(residual)) or float(residual) > 150):
        raise PreparationError(f"Fingerprint verification p95 {float(residual):.0f} ms exceeds 150 ms.")
    substantial = substantial_unmatched_spans(report)
    if ending_cutoff(report, substantial, video_duration, companion_duration, ending_after_percent) is not None:
        validate_linear_fingerprint(report)
        return confidence
    equal_runtime_terminal = (
        ending_after_percent != "strict"
        and equal_runtime_terminal_candidate(substantial, video_duration, companion_duration)
        and confidence >= 0.95
        and (residual is None or float(residual) <= 50)
    )
    companion_surplus_after_playback = (
        len(substantial) == 1
        and video_duration is not None
        and companion_duration is not None
        and companion_duration >= video_duration - 2
        and substantial[0][0] >= video_duration - 2
        and companion_duration - substantial[0][1] <= 2
        and confidence >= 0.9
        and (residual is None or float(residual) <= 50)
    )
    if equal_runtime_terminal or companion_surplus_after_playback:
        substantial = []
    if substantial:
        summary = ", ".join(f"{start:.0f}-{end:.0f}s" for start, end in substantial)
        raise MissingSpan(f"Fingerprint evidence is missing for a substantial span ({summary}).")
    return confidence


def review_assessment(report):
    # A conclusive *insufficiency of match evidence* is not proof that a
    # particular provider release is wrong or safe to delete.
    identity = report.get("identity_check") if isinstance(report, dict) else None
    confidence = report.get("confidence") if isinstance(report, dict) else None
    coverage = identity.get("coverage") if isinstance(identity, dict) else None
    known_failure = (
        isinstance(identity, dict)
        and identity.get("status") == "fail"
        and identity.get("policy_revision")
        == "distributed-identity-local-signal-v6+bounded-local-uncertainty-v1+raw-local-offset-targets-v1"
        and type(confidence) in (float, int)
        and 0 <= confidence <= 1
        and type(coverage) in (float, int)
        and 0 <= coverage <= 1
        and type(identity.get("match_count")) is int
        and identity["match_count"] >= 0
        and isinstance(identity.get("supported_ranges"), list)
    )
    return {
        "version": 1,
        "verdict": "review-only",
        "reasonCode": "identity-not-established" if known_failure else "preparation-inconclusive",
    }


def validate_linear_fingerprint(report: dict) -> None:
    """Don't publish a forced linear fit that disagrees with robust local evidence."""
    segments = report.get("segments", [])
    if report.get("mode") not in {"offset", "drift"} or len(segments) != 1:
        return
    segment = segments[0]
    for span in report.get("fingerprint_spans", []):
        if span["ad_end"] - span["ad_start"] < 20:
            continue
        center = (span["ad_start"] + span["ad_end"]) / 2
        predicted = segment["dst_start"] + (center - segment["src_start"]) * segment["stretch"] - center
        if abs(predicted - span["offset"]) > 0.25:
            raise PreparationDeferred(
                "The linear alignment disagrees with local fingerprint evidence; warp needs review."
            )
