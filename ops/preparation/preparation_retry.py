"""Bounded local retries. This module cannot contact Arr or classify a bad release."""
import errno
from subprocess import TimeoutExpired


RETRY_DELAYS = (15 * 60, 60 * 60)
TEMPORARY_IO = frozenset(getattr(errno, name) for name in (
    "EAGAIN", "EBUSY", "EINTR", "ESTALE", "ETIMEDOUT",
) if hasattr(errno, name))


def retryable_failure(error):
    for _ in range(8):
        if isinstance(error, TimeoutExpired) or isinstance(error, OSError) and error.errno in TEMPORARY_IO:
            return True
        error = error.__cause__
        if error is None:
            break
    return False


def retry_state(previous, review, generation, now):
    if (not generation or not review or review.get("state") != "review-required"
            or review.get("localRetryEligible") is not True or review.get("pairGeneration") != generation):
        return None
    existing = previous.get("autoRetry") if isinstance(previous, dict) else None
    if isinstance(existing, dict) and existing.get("generation") == generation:
        attempts, not_before = existing.get("attempts"), existing.get("notBefore")
        if type(attempts) is int and 0 <= attempts <= len(RETRY_DELAYS) and type(not_before) is int and not_before >= 0:
            return existing
        # A malformed reservation must never reopen the retry budget.
        return {"generation": generation, "attempts": len(RETRY_DELAYS), "notBefore": now}
    return {"generation": generation, "attempts": 0, "notBefore": now + RETRY_DELAYS[0]}


def retry_pending(state):
    return bool(state and state["attempts"] < len(RETRY_DELAYS))


def reserve_retry(state, now):
    attempts = state["attempts"] + 1
    delay = RETRY_DELAYS[attempts] if attempts < len(RETRY_DELAYS) else 0
    return {**state, "attempts": attempts, "notBefore": now + delay}


def retry_fields(previous, review, enabled, now):
    generation = review.get("pairGeneration")
    automatic = retry_state(previous, review, generation, now) if enabled else None
    prior = previous.get("autoRetry") if isinstance(previous, dict) else None
    saved = automatic or (prior if isinstance(prior, dict) and prior.get("generation") == generation
                          and type(prior.get("attempts")) is int else None)
    return ({"autoRetry": saved, "attempts": saved["attempts"], "actionPending": retry_pending(automatic)}
            if saved else {})
