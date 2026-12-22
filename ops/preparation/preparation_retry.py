"""Bounded local retries. This module cannot contact Arr or classify a bad release."""

import errno
import json
import os
import re
import stat
from pathlib import Path
from subprocess import TimeoutExpired

from path_safety import safe_unlink

RETRY_DELAYS = (15 * 60, 60 * 60)
TEMPORARY_IO = frozenset(
    getattr(errno, name)
    for name in (
        "EAGAIN",
        "EBUSY",
        "EINTR",
        "ESTALE",
        "ETIMEDOUT",
    )
    if hasattr(errno, name)
)


def retryable_failure(error):
    for _ in range(8):
        if isinstance(error, TimeoutExpired) or isinstance(error, OSError) and error.errno in TEMPORARY_IO:
            return True
        error = error.__cause__
        if error is None:
            break
    return False


def retry_state(previous, review, generation, now):
    if (
        not generation
        or not review
        or review.get("state") != "review-required"
        or review.get("localRetryEligible") is not True
        or review.get("pairGeneration") != generation
    ):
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
    saved = automatic or (
        prior
        if isinstance(prior, dict) and prior.get("generation") == generation and type(prior.get("attempts")) is int
        else None
    )
    return (
        {"autoRetry": saved, "attempts": saved["attempts"], "actionPending": retry_pending(automatic)} if saved else {}
    )


def retry_request(value, filename_issue: str | None) -> tuple[str, str | None] | None:
    if not isinstance(value, dict) or value.get("action") != "retry":
        return None
    version = value.get("version", 1)
    if type(version) is not int or version != 1:
        return None
    issue, revision = value.get("issueId"), value.get("revision")
    if not isinstance(issue, str) or not re.fullmatch(r"[a-f0-9]{64}", issue):
        return None
    if filename_issue and issue != filename_issue:
        return None
    if "revision" in value and (
        not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", revision)
    ):
        return None
    return issue, revision


def read_retry_requests(control_path: Path) -> dict[str, list[tuple[Path, str | None]]]:
    requests: dict[str, list[tuple[Path, str | None]]] = {}
    if control_path.is_symlink() or not control_path.is_dir():
        return requests
    with os.scandir(control_path) as entries:
        checked = 0
        for index, entry in enumerate(entries):
            if index >= 1024 or checked >= 256:
                break
            modern = re.fullmatch(r"retry-([a-f0-9]{64})\.json", entry.name)
            legacy = re.fullmatch(r"\d+-[a-f0-9-]{36}\.json", entry.name)
            if not (modern or legacy) or not entry.is_file(follow_symlinks=False):
                continue
            checked += 1
            try:
                descriptor = os.open(
                    entry.path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
                )
                with os.fdopen(descriptor, "rb") as handle:
                    info = os.fstat(handle.fileno())
                    if not stat.S_ISREG(info.st_mode) or info.st_size > 512:
                        continue
                    payload = handle.read(513)
                if len(payload) > 512:
                    continue
                if request := retry_request(json.loads(payload), modern[1] if modern else None):
                    issue, revision = request
                    requests.setdefault(issue, []).append((Path(entry.path), revision))
            except OSError, ValueError:
                continue
    return requests


class RetryBatch:
    """Persist outcomes before acknowledging requests; leave queued work on disk."""

    def __init__(self, pending, outcomes):
        self.pending = pending
        self.outcomes = outcomes
        self.handled = []

    def claim(self, issue):
        requests = self.pending.pop(issue, [])
        self.handled.extend(path for path, key in requests if key in self.outcomes)
        return [(path, key) for path, key in requests if key not in self.outcomes]

    def finish(self, requests, outcome: str):
        for filename, revision in requests:
            self.handled.append(filename)
            if revision is not None:
                self.outcomes.setdefault(revision, outcome)
        for revision in list(self.outcomes)[:-512]:
            self.outcomes.pop(revision, None)

    def finish_missing(self):
        for requests in self.pending.values():
            self.finish(requests, "source-unavailable")

    def acknowledge(self):
        for filename in self.handled:
            safe_unlink(filename)
