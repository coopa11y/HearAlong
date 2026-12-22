"""Decide whether a discovered pair needs work without modifying its files or state."""

import json
import os
from dataclasses import dataclass
from pathlib import Path

from ending_policy import ending_rule, receipt_rule
from preparation_retry import retry_pending, retry_state
from prepare import attempt_path, pair_generation
from ready_index import read_bounded_receipt, verified_ready_audio


@dataclass(frozen=True)
class Pair:
    video: Path
    companion: Path
    receipt: Path
    source: str
    primary_stat: os.stat_result
    generation: list[list[str]]
    signature: str

    @classmethod
    def inspect(cls, video, companion, receipt, source):
        primary, secondary = video.stat(), companion.stat()
        # Preserve the existing durable signature format across upgrades.
        signature = json.dumps(
            [
                str(video.resolve()),
                primary.st_size,
                primary.st_mtime_ns,
                str(companion.resolve()),
                secondary.st_size,
                secondary.st_mtime_ns,
            ],
            separators=(",", ":"),
        )
        return cls(video, companion, receipt, source, primary, pair_generation(primary, secondary), signature)


@dataclass(frozen=True)
class Plan:
    action: str
    last_good: bool
    preserved: bool
    reservation: dict | None = None


def stale_review_generation(review: dict | None, proof: list[list[str]]) -> bool:
    # Replacing a file can leave its path, size and mtime unchanged. The review
    # belongs to the recorded pair, independently of permission to repair it.
    if not review:
        return False
    recorded = review.get("pairGeneration")
    return recorded != proof and (isinstance(recorded, list) or review.get("repairAllowed") is True)


def pair_action(
    *,
    controller: bool,
    ready: bool,
    review: bool,
    stale_review: bool,
    preserved: bool,
    changed: bool,
    requested: bool,
    auto_due: bool,
    can_prepare: bool,
) -> str:
    """Decide only. The coordinator owns reservations, checkpoints and writes."""
    if controller:
        return "queued" if stale_review or not (ready or review) else "observe"
    needed = (changed and not preserved) or requested or auto_due or not (ready or review or preserved)
    if not needed:
        return "observe"
    if not can_prepare:
        return "queued"
    return "force" if changed or requested or auto_due else "prepare"


def ending_changed(path, source, current):
    try:
        rule = ending_rule(path, source)
        return rule is not None and rule != receipt_rule(current)
    except OSError, ValueError:
        return False  # Invalid configuration must not force a retry.


def previous_attempt(pair, previous, last_good):
    if not last_good or previous.get("signature") != pair.signature or previous.get("preservedReady") is not True:
        return None
    attempt = read_bounded_receipt(attempt_path(pair.receipt))
    if attempt and attempt.get("sourcePath") == pair.source and attempt.get("state") == "review-required":
        return attempt
    return None


def due_retry(previous, failure, generation, now):
    automatic = retry_state(previous, failure, generation, now)
    if retry_pending(automatic) and automatic["notBefore"] <= now:
        return automatic
    return None


def plan_pair(
    pair: Pair,
    current,
    previous,
    ready_signature,
    *,
    controller,
    minimum_confidence,
    ending_path,
    requested,
    auto_available,
    can_prepare,
    now,
) -> Plan:
    row = current if current and current.get("sourcePath") == pair.source else {}
    previous = previous if isinstance(previous, dict) else {}
    published = row.get("state") == "ready"
    generation = row.get("pairGeneration")
    last_good = bool(verified_ready_audio(pair.receipt, row, pair.source, pair.primary_stat, minimum_confidence))
    ready = last_good and generation == pair.generation
    # Do not repeatedly render a damaged publication. Keep it actionable until
    # it verifies, the inputs change, or an administrator requests a retry.
    damaged = published and generation == pair.generation and not last_good
    review = row.get("state") == "review-required"
    stale = review and stale_review_generation(row, pair.generation)
    changed = (
        ready
        and ready_signature is not None
        and ready_signature != pair.signature
        or review
        and (
            previous.get("signature", pair.signature) != pair.signature
            or ending_changed(ending_path, pair.source, row)
            or stale
        )
    )
    attempt = previous_attempt(pair, previous, last_good)
    if stale_review_generation(attempt, pair.generation):
        attempt = None
        changed = True

    automatic = None
    if auto_available and not requested and not changed:
        automatic = due_retry(previous, attempt or row, pair.generation, now)
    preserved = attempt is not None
    action = pair_action(
        controller=controller,
        ready=ready,
        review=review or damaged,
        stale_review=stale,
        preserved=preserved,
        changed=changed,
        requested=requested,
        auto_due=automatic is not None,
        can_prepare=can_prepare,
    )
    return Plan(action, last_good, preserved, automatic if action == "force" else None)
