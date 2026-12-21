#!/usr/bin/env python3
"""Prepare companion audio or observe pending companion imports; never repair Arr media."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import time

from job_staging import cleanup_abandoned_jobs
from prepare import ENDING_POLICY_PATH, MAPPINGS, OUTPUT_ROOT, WORK_ROOT, PreparationError, atomic_json, attempt_path, discover_pairs, matching_ready_audio, output_paths, pair_generation, prepare_pair, ready_audio_path
from ending_policy import ending_rule, receipt_rule
from path_safety import safe_unlink
from preparation_retry import reserve_retry, retry_fields, retry_pending, retry_state
from preparation_config import minimum_confidence as configured_minimum_confidence, preparation_setting
from plugin_runtime import plugin_enabled, plugin_heartbeat
from preparation_track import read_preparation_policy
from ready_index import read_bounded_receipt as receipt_state, recover_ready_sources


STATE_PATH = Path(os.environ.get("HEARALONG_MONITOR_STATE", "/state/remediation.json"))
CONTROL_PATH = Path(preparation_setting("CONTROL_PATH", "/control"))
INTERVAL = int(os.environ.get("HEARALONG_MONITOR_INTERVAL", "900"))
MAX_PREPARATIONS = max(1, int(os.environ.get("HEARALONG_MAX_PREPARATIONS_PER_CYCLE", "4")))
CONFIG_PATH = Path(os.environ.get("HEARALONG_WORKER_POLICY_FILE", "/worker-policy/policy.json"))
STATE_SCHEMA_VERSION = 1
STATE_MAX_BYTES = 8 * 1024 * 1024

def load_state() -> dict[str, object]:
    try:
        if STATE_PATH.is_symlink():
            raise RuntimeError("Refusing to load linked remediation state.")
        with STATE_PATH.open("rb") as handle:
            payload = handle.read(STATE_MAX_BYTES + 1)
        if len(payload) > STATE_MAX_BYTES:
            raise RuntimeError("Remediation state exceeds its safety limit; the monitor stopped.")
        value = json.loads(payload)
        if not isinstance(value, dict):
            raise RuntimeError("Invalid remediation state; the monitor stopped.")
        version = value.get("schemaVersion", STATE_SCHEMA_VERSION)
        if version != STATE_SCHEMA_VERSION:
            raise RuntimeError(f"Unsupported remediation state schema {version}; the monitor stopped.")
        value["schemaVersion"] = STATE_SCHEMA_VERSION
        return value
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as error:
        raise RuntimeError("Unreadable remediation state; the monitor stopped.") from error


def pair_snapshot(video: Path, companion_source: Path) -> tuple[str, list[list[str]]]:
    primary, companion = video.stat(), companion_source.stat()
    # Keep the durable signature format; both checks refer to the same metadata snapshot.
    signature = json.dumps([str(video.resolve()), primary.st_size, primary.st_mtime_ns,
                            str(companion_source.resolve()), companion.st_size, companion.st_mtime_ns], separators=(",", ":"))
    return signature, pair_generation(primary, companion)


def ready_receipt_sources(minimum_confidence: float = 0.9) -> set[str]:
    return recover_ready_sources(OUTPUT_ROOT, MAPPINGS, minimum_confidence)


def rebuild_ready_index(state: dict, minimum_confidence: float) -> int:
    sources = ready_receipt_sources(minimum_confidence)
    signatures = state.setdefault("readySignatures", {})
    if not isinstance(signatures, dict):
        raise RuntimeError("Invalid readiness state section.")
    for key in signatures.keys() - sources:
        signatures.pop(key)
    # A retired companion can still have a usable prepared track, but it
    # cannot supply a current pair signature or authorize an automatic retry.
    state["readyCount"] = len(sources)
    return len(sources)


def issue_id(source_path: str) -> str:
    return hashlib.sha256(source_path.encode()).hexdigest()


def retry_requests() -> dict[str, list[tuple[Path, str | None]]]:
    requests: dict[str, list[tuple[Path, str | None]]] = {}
    if CONTROL_PATH.is_symlink() or not CONTROL_PATH.is_dir():
        return requests
    with os.scandir(CONTROL_PATH) as entries:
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
                descriptor = os.open(entry.path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
                with os.fdopen(descriptor, "rb") as handle:
                    info = os.fstat(handle.fileno())
                    if not stat.S_ISREG(info.st_mode) or info.st_size > 512:
                        continue
                    payload = handle.read(513)
                if len(payload) > 512:
                    continue
                value = json.loads(payload)
                issue = value.get("issueId") if isinstance(value, dict) and value.get("action") == "retry" else None
                if isinstance(issue, str) and re.fullmatch(r"[a-f0-9]{64}", issue) and (not modern or modern[1] == issue):
                    revision = value.get("revision")
                    if not isinstance(revision, str) or not re.fullmatch(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}", revision):
                        revision = None
                    requests.setdefault(issue, []).append((Path(entry.path), revision))
            except (OSError, ValueError):
                continue
    return requests


def new_counts() -> dict[str, int]:
    return {
        "pairs": 0, "prepared": 0, "review": 0, "searches": 0, "errors": 0, "preparationQueued": 0,
    }


def disposable_review(record: object) -> bool:
    # Forgetting a reservation would re-open its automatic retry budget.
    return (isinstance(record, dict) and record.get("state") == "review-required"
            and "autoRetry" not in record and not record.get("actionPending")
            and not record.get("preservedReady") and not record.get("retainWithoutPair"))


def checkpoint_state(state: dict[str, object], *, heartbeat: bool = True) -> None:
    if heartbeat:
        state["lastCycle"] = int(time.time())
    state["schemaVersion"] = STATE_SCHEMA_VERSION
    if len(json.dumps(state, indent=2).encode("utf-8")) + 1 > STATE_MAX_BYTES:
        # Terminal display history and rebuildable readiness are disposable;
        # unfinished action and retirement transactions are not.
        for key, keep in (("readySignatures", 10000), ("records", 2000)):
            section = state.get(key)
            if not isinstance(section, dict):
                continue
            terminal = [name for name, value in section.items() if key == "readySignatures" or disposable_review(value)]
            for name in terminal[:-keep]:
                section.pop(name, None)
        if len(json.dumps(state, indent=2).encode("utf-8")) + 1 > STATE_MAX_BYTES:
            raise RuntimeError("State cannot be compacted safely; the previous readable checkpoint was retained.")
    atomic_json(STATE_PATH, state)


def preparation_confidence() -> float:
    policy = read_preparation_policy(CONFIG_PATH)
    return policy[0] if policy else configured_minimum_confidence()

class PolicyPermissionError(PermissionError):
    pass


def check_policy_permissions() -> None:
    for path in (CONFIG_PATH, ENDING_POLICY_PATH):
        try:
            with path.open("rb"):
                pass
        except FileNotFoundError:
            continue
        except PermissionError as error:
            raise PolicyPermissionError("Preparation policy is unreadable: check the policy volume and shared group 1000.") from error


def monitor_roles() -> tuple[bool, bool]:
    controller = os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1"
    preparation = os.environ.get("HEARALONG_PREPARE_ONLY") == "1"
    if controller and preparation:
        raise RuntimeError("Preparation and Arr control must use separate processes.")
    if not (controller or preparation) and os.environ.get("HEARALONG_PLUGIN_POLICY_PATH"):
        raise RuntimeError("Set exactly one plugin role to use managed policy.")
    return controller, preparation


def run_cycle(dry_run: bool = False) -> dict[str, int]:
    controller, preparation = monitor_roles()
    if (controller or preparation) and not plugin_enabled("arr" if controller else "preparation"):
        return {"disabled": 1}
    if not controller:
        check_policy_permissions()
    # A legacy unsplit invocation is also read-only: old policy files cannot
    # authorize local overlay changes, even though the API rejects Arr writes.
    counts = monitor_cycle(dry_run, controller, preparation)
    if controller and not plugin_enabled("arr"):
        return counts
    if controller and not dry_run:
        from arr_settings import process_settings
        process_settings(STATE_PATH.parent)
    if controller and not dry_run and os.environ.get("HEARALONG_COMPANION_SEARCH") == "1" and plugin_enabled("arr"):
        from companion_search import JOURNAL_PATH, MANIFEST_PATH, load_manifest, resume_pending
        if JOURNAL_PATH.is_file():
            counts.update({f"import_{key}": value for key, value in
                           resume_pending(load_manifest(MANIFEST_PATH), JOURNAL_PATH).items()})
    if controller and not dry_run and plugin_enabled("arr"):
        from arr_inventory import inventory_options, publish_connections, run_inventory
        from ui_search_requests import tick

        publish_connections(STATE_PATH.parent)
        tick(receipt_state)
        ongoing, backfill = inventory_options()
        if (ongoing or backfill) and plugin_enabled("arr"):
            counts.update(run_inventory(ongoing=ongoing, backfill=backfill))
        if os.environ.get("HEARALONG_MANAGE_LIBRARY_LINKS") == "1" and plugin_enabled("arr"):
            from library_links import run_library_links

            counts.update({f"library_links_{key}": value for key, value in run_library_links(apply=True).items()})
    return counts


def scheduled_pairs(pairs: list[tuple[Path, Path]], cursor: object, limit: int):
    start = next((index for index, pair in enumerate(pairs) if str(pair[0]).casefold() > cursor), 0) if isinstance(cursor, str) else 0
    for index in range(min(limit, len(pairs))):
        yield pairs[(start + index) % len(pairs)]


def stale_review_generation(review: dict | None, proof: list[list[str]]) -> bool:
    # Replacing a file can leave its path, size and mtime unchanged. The review
    # belongs to the recorded pair, independently of permission to repair it.
    if not review:
        return False
    recorded = review.get("pairGeneration")
    return recorded != proof and (isinstance(recorded, list) or review.get("repairAllowed") is True)


def pair_action(*, controller: bool, ready: bool, review: bool, stale_review: bool,
                preserved: bool, changed: bool, requested: bool, auto_due: bool,
                can_prepare: bool) -> str:
    """Decide only. The coordinator owns reservations, checkpoints and writes."""
    if controller:
        return "queued" if stale_review or not (ready or review) else "observe"
    needed = ((changed and not preserved) or requested or auto_due
              or not (ready or review or preserved))
    if not needed:
        return "observe"
    if not can_prepare:
        return "queued"
    return "force" if changed or requested or auto_due else "prepare"


def monitor_cycle(dry_run: bool, controller: bool, prepare_only: bool) -> dict[str, int]:
    state = load_state()
    state.pop("healthError", None)
    records = state.setdefault("records", {})
    ready_signatures = state.setdefault("readySignatures", {})
    retry_outcomes = state.setdefault("retryOutcomes", {})
    if not isinstance(records, dict) or not isinstance(ready_signatures, dict) or not isinstance(retry_outcomes, dict):
        raise RuntimeError("Invalid preparation state sections.")
    counts = new_counts()
    counts["stagingCleaned"] = 0 if dry_run or controller else cleanup_abandoned_jobs(WORK_ROOT)
    pending_retries = {} if dry_run or controller else retry_requests()
    handled_retries = []

    def finish_retries(requests, outcome: str) -> None:
        for filename, revision in requests:
            handled_retries.append(filename)
            if revision is not None and revision not in retry_outcomes:
                retry_outcomes[revision] = outcome
        for revision in list(retry_outcomes)[:-512]:
            retry_outcomes.pop(revision, None)
    discovered_sources: set[str] = set()
    preparations_left = MAX_PREPARATIONS
    auto_retry_enabled = prepare_only and not controller and os.environ.get("HEARALONG_AUTO_RETRY_PREPARATION") == "1"
    auto_retry_remaining = int(auto_retry_enabled)
    counts["automaticRetries"] = 0
    minimum_confidence = preparation_confidence() if prepare_only else 0.9
    if not controller and not dry_run and "readyCount" not in state:
        rebuild_ready_index(state, minimum_confidence)
        checkpoint_state(state)
    pairs = discover_pairs()
    cursor = state.get("controllerCursor" if controller else "preparationCursor")
    for video, companion_source in scheduled_pairs(pairs, cursor, 256 if controller else len(pairs)):
        if (controller or prepare_only) and not plugin_enabled("arr" if controller else "preparation"):
            if not dry_run:
                checkpoint_state(state)
                for filename in handled_retries:
                    safe_unlink(filename)
            return counts
        if controller:
            state["controllerCursor"] = str(video).casefold()
        counts["pairs"] += 1
        _, receipt_path, _, source_path = output_paths(video)
        discovered_sources.add(source_path)
        current = receipt_state(receipt_path)
        try:
            pair_signature, proof = pair_snapshot(video, companion_source)
        except OSError:
            counts["errors"] += 1
            continue
        previous = records.get(source_path)
        known_ready = matching_ready_audio(receipt_path, current, source_path, proof)
        known_review = current and current.get("sourcePath") == source_path and current.get("state") == "review-required"
        policy_changed = False
        if known_review:
            try:
                configured_rule = ending_rule(ENDING_POLICY_PATH, source_path)
                policy_changed = configured_rule is not None and configured_rule != receipt_rule(current)
            except (OSError, ValueError):
                pass  # A bad optional setting must not trigger a forced retry.
        stale_review = bool(known_review and stale_review_generation(current, proof))
        changed = (known_ready and source_path in ready_signatures and ready_signatures[source_path] != pair_signature
                   or known_review and isinstance(previous, dict) and previous.get("signature") != pair_signature
                   or policy_changed or stale_review)
        request_files = pending_retries.pop(issue_id(source_path), [])
        handled_retries.extend(filename for filename, revision in request_files if revision in retry_outcomes)
        request_files = [(filename, revision) for filename, revision in request_files if revision not in retry_outcomes]
        attempted_preparation = False
        attempted_retry = False
        last_good = bool(current and current.get("sourcePath") == source_path and ready_audio_path(receipt_path, current)
                         and isinstance(current.get("pairGeneration"), list) and current["pairGeneration"][:1] == proof[:1])
        previous_attempt = (last_good and isinstance(previous, dict) and previous.get("signature") == pair_signature
                            and previous.get("preservedReady") is True)
        failure_receipt = receipt_state(attempt_path(receipt_path)) if previous_attempt else current if known_review else None
        if failure_receipt and failure_receipt.get("sourcePath") != source_path:
            failure_receipt = None
        if previous_attempt and stale_review_generation(failure_receipt, proof):
            previous_attempt = False
            changed = True
        now = int(time.time())
        automatic = retry_state(previous, failure_receipt, proof, now) if auto_retry_enabled else None
        auto_due = (not request_files and not changed and retry_pending(automatic)
                    and automatic["notBefore"] <= now)
        failed = bool(previous_attempt)
        action = pair_action(controller=controller, ready=bool(known_ready), review=bool(known_review),
                             stale_review=stale_review, preserved=previous_attempt, changed=bool(changed),
                             requested=bool(request_files), auto_due=bool(auto_due and auto_retry_remaining),
                             can_prepare=preparations_left > 0 and not dry_run)
        if action == "queued":
            counts["preparationQueued"] += 1
            continue
        if action in {"prepare", "force"}:
            preparations_left -= 1
            state["preparationCursor"] = str(video).casefold()
            if auto_due and auto_retry_remaining:
                # Consume the attempt before any expensive work. Restarting cannot
                # run the same reservation twice, even after abrupt interruption.
                records[source_path] = {**(previous or {}), "autoRetry": reserve_retry(automatic, now)}
                checkpoint_state(state)
                auto_retry_remaining -= 1
                counts["automaticRetries"] += 1
            try:
                attempted_preparation = True
                result = prepare_pair(video, companion_source, minimum_confidence, force=action == "force")
                if result in {"prepared", "promoted-ready"}:
                    counts["prepared"] += 1
            except (PreparationError, OSError):
                counts["errors"] += 1
                failed = True
            else:
                failed = False
            attempted_retry = bool(request_files)

        current = receipt_state(receipt_path)
        preserved_ready = bool(failed and last_good and ready_audio_path(receipt_path, current))
        if preserved_ready:
            current = receipt_state(attempt_path(receipt_path))
        try:
            final_proof = pair_generation(video.stat(), companion_source.stat())
        except OSError:
            counts["errors"] += 1
            if attempted_retry:
                finish_retries(request_files, "needs-review")
            continue
        if not failed and matching_ready_audio(receipt_path, current, source_path, final_proof):
            if attempted_retry:
                finish_retries(request_files, "verified")
            records.pop(source_path, None)
            ready_signatures[source_path] = pair_signature
            continue
        if not current or current.get("sourcePath") != source_path or current.get("state") != "review-required":
            if attempted_retry:
                finish_retries(request_files, "needs-review")
            records.pop(source_path, None)
            continue

        records[source_path] = {
            "signature": pair_signature,
            "reason": current.get("reason") or "Audio rendering needs review.",
            "confidence": current.get("confidence"),
            "preservedReady": preserved_ready,
            "state": "review-required",
            "reviewRequired": True,
            **({"lastAttempt": now} if attempted_preparation else (
                {"lastAttempt": previous["lastAttempt"]} if isinstance(previous, dict) and "lastAttempt" in previous else {})),
            **({"lastError": "Temporary audio preparation failure."} if current.get("localRetryEligible") is True else {}),
            **retry_fields(records.get(source_path), current, auto_retry_enabled, int(time.time())),
        }
        if attempted_retry:
            finish_retries(request_files, "needs-review")
        counts["review"] += 1

    if not controller or len(pairs) <= 256:
        expire_missing_records(records, discovered_sources)
    if not controller:
        counts["ready"] = rebuild_ready_index(state, minimum_confidence)
    for requests in pending_retries.values():
        finish_retries(requests, "source-unavailable")
    if not dry_run:
        checkpoint_state(state)
    for request_file in handled_retries:
        safe_unlink(request_file)
    return counts


def expire_missing_records(records: dict[str, object], discovered_sources: set[str]) -> None:
    for source_path, record in list(records.items()):
        if source_path in discovered_sources:
            continue
        # Keep historical action records for inspection, but never replay them.
        if isinstance(record, dict) and record.get("retainWithoutPair") is True:
            continue
        records.pop(source_path, None)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--rebuild-ready-index", action="store_true",
                        help="Recount prepared tracks without preparing media or processing pending jobs.")
    args = parser.parse_args()
    if args.rebuild_ready_index:
        if os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1":
            parser.error("rebuild the index in the preparation worker, not the Arr controller")
        state = load_state()
        print(json.dumps({"ready": rebuild_ready_index(state, preparation_confidence())}), flush=True)
        if not args.dry_run:
            checkpoint_state(state, heartbeat=False)
        return 0
    try:
        controller, preparation = monitor_roles()
    except RuntimeError as error:
        parser.error(str(error))
    capability = "arr" if controller else "preparation"
    if args.dry_run or args.once or not (controller or preparation):
        return monitor_loop(args, capability)
    with plugin_heartbeat(STATE_PATH.parent, capability):
        return monitor_loop(args, capability)


def monitor_loop(args, capability: str) -> int:
    while True:
        enabled_before = plugin_enabled(capability)
        try:
            print(json.dumps(run_cycle(args.dry_run)), flush=True)
        except PolicyPermissionError as error:
            print(json.dumps({"error": str(error)}), flush=True)
            if not args.dry_run:
                state = load_state()
                state["healthError"] = "policy-permissions"
                checkpoint_state(state, heartbeat=False)
            if args.once:
                return 1
        except Exception as error:
            print(json.dumps({"error": str(error)}), flush=True)
            if args.once:
                return 1
        if args.once:
            return 0
        settings_loop = capability == "arr" and bool(os.environ.get("HEARALONG_ARR_SETTINGS_DIR")) and not args.dry_run
        managed = bool(os.environ.get("HEARALONG_PLUGIN_POLICY_PATH"))
        if not settings_loop and not managed:
            time.sleep(INTERVAL)
            continue

        deadline = time.monotonic() + INTERVAL
        while (remaining := deadline - time.monotonic()) > 0:
            time.sleep(min(5, remaining))
            enabled_now = plugin_enabled(capability)
            if enabled_now != enabled_before:
                break
            if not enabled_now or not settings_loop:
                continue
            try:
                from arr_inventory import publish_connections
                from arr_settings import process_settings
                from ui_search_requests import tick

                if process_settings(STATE_PATH.parent):
                    publish_connections(STATE_PATH.parent)
                if plugin_enabled("arr"):
                    tick(receipt_state)
            except (OSError, RuntimeError, ValueError, sqlite3.Error):
                print(json.dumps({"error": "Arr connection or search requests could not be processed."}), flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
