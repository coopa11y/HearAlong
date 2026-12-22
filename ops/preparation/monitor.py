"""Prepare companion audio or observe pending companion imports; never repair Arr media."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import time
from dataclasses import dataclass, field
from pathlib import Path

from job_staging import cleanup_abandoned_jobs
from output_budget import OutputBudget, StorageHold, writer_batch
from plugin_runtime import plugin_enabled, plugin_heartbeat
from preparation_config import minimum_confidence as configured_minimum_confidence
from preparation_config import preparation_setting
from preparation_mappings import mapping_error
from preparation_plan import Pair, Plan, plan_pair
from preparation_retry import RetryBatch, read_retry_requests, reserve_retry, retry_fields
from preparation_track import read_preparation_policy
from prepare import (
    ENDING_POLICY_PATH,
    MAPPINGS,
    OUTPUT_ROOT,
    WORK_ROOT,
    PreparationError,
    atomic_json,
    attempt_path,
    discover_pairs,
    output_paths,
    pair_generation,
    prepare_pair,
)
from ready_index import read_bounded_receipt as receipt_state
from ready_index import recover_ready_sources, verified_ready_audio

STATE_PATH = Path(os.environ.get("HEARALONG_MONITOR_STATE", "/state/remediation.json"))
CONTROL_PATH = Path(preparation_setting("CONTROL_PATH", "/control"))
INTERVAL = int(os.environ.get("HEARALONG_MONITOR_INTERVAL", "900"))
MAX_PREPARATIONS = max(1, int(os.environ.get("HEARALONG_MAX_PREPARATIONS_PER_CYCLE", "4")))
CONFIG_PATH = Path(os.environ.get("HEARALONG_WORKER_POLICY_FILE", "/worker-policy/policy.json"))
STATE_SCHEMA_VERSION = 1
STATE_MAX_BYTES = 8 * 1024 * 1024
MAX_STORAGE_HOLDS = 8192


class MonitorStateError(RuntimeError):
    """A damaged or incompatible checkpoint must never reset progress."""


def validate_checkpoint(value: dict) -> None:
    version = value.get("schemaVersion", STATE_SCHEMA_VERSION)
    if type(version) is not int or version != STATE_SCHEMA_VERSION:
        raise MonitorStateError(f"Unsupported remediation state schema {version}; the monitor stopped.")
    if any(not isinstance(value.get(key, {}), dict) for key in ("records", "readySignatures", "retryOutcomes")):
        raise MonitorStateError("Invalid preparation state sections.")


def load_state() -> dict[str, object]:
    try:
        if STATE_PATH.is_symlink():
            raise MonitorStateError("Refusing to load linked remediation state.")
        with STATE_PATH.open("rb") as handle:
            payload = handle.read(STATE_MAX_BYTES + 1)
        if len(payload) > STATE_MAX_BYTES:
            raise MonitorStateError("Remediation state exceeds its safety limit; the monitor stopped.")
        value = json.loads(payload)
        if not isinstance(value, dict):
            raise MonitorStateError("Invalid remediation state; the monitor stopped.")
        validate_checkpoint(value)
        value["schemaVersion"] = STATE_SCHEMA_VERSION
        return value
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as error:
        raise MonitorStateError("Unreadable remediation state; the monitor stopped.") from error


def ready_receipt_sources(minimum_confidence: float = 0.9, invalid=None) -> set[str]:
    return recover_ready_sources(OUTPUT_ROOT, MAPPINGS, minimum_confidence, invalid)


def rebuild_ready_index(
    state: dict, minimum_confidence: float, discovered: set[str] | None = None, *, publish: bool = False
) -> int:
    invalid: set[str] = set()
    sources = ready_receipt_sources(minimum_confidence, invalid)
    if discovered is not None:
        # A damaged publication may have outlived its companion. It still
        # needs attention, but cannot be retried until the pair returns.
        records = state["records"]
        for source in invalid - sources:
            code = "invalid-audio" if source in discovered else "missing-input"
            records[source] = {
                **records.get(source, {}),
                "issueCode": code,
                "state": "review-required",
                "reviewRequired": True,
            }
    signatures = state.setdefault("readySignatures", {})
    if not isinstance(signatures, dict):
        raise MonitorStateError("Invalid readiness state section.")
    for key in signatures.keys() - sources:
        signatures.pop(key)
    # A retired companion can still have a usable prepared track, but it
    # cannot supply a current pair signature or authorize an automatic retry.
    state["readyCount"] = len(sources)
    if publish:
        # Only the preparation image owns this read-only view. Never let a cache
        # write failure prevent a checkpoint of reservations or retry outcomes.
        from ending_titles import publish_titles

        try:
            state["endingTitles"] = publish_titles(STATE_PATH, sources, state.get("endingTitles"))
        except OSError, ValueError, sqlite3.Error:
            state["endingTitles"] = {"unavailable": True}
            print(json.dumps({"error": "Cannot publish ending titles. Check space and state permissions."}), flush=True)
    return len(sources)


def issue_id(source_path: str) -> str:
    return hashlib.sha256(source_path.encode()).hexdigest()


def retry_requests():
    return read_retry_requests(CONTROL_PATH)


def new_counts() -> dict[str, int]:
    return {
        "pairs": 0,
        "prepared": 0,
        "review": 0,
        "searches": 0,
        "errors": 0,
        "preparationQueued": 0,
    }


def disposable_review(record: object) -> bool:
    # Forgetting a reservation would re-open its automatic retry budget.
    return (
        isinstance(record, dict)
        and record.get("state") == "review-required"
        and "autoRetry" not in record
        and not record.get("actionPending")
        and not record.get("preservedReady")
        and not record.get("retainWithoutPair")
    )


def checkpoint_state(state: dict[str, object], *, heartbeat: bool = True) -> None:
    validate_checkpoint(state)
    if heartbeat:
        state["lastCycle"] = int(time.time())
    state["schemaVersion"] = STATE_SCHEMA_VERSION
    if len(json.dumps(state, indent=2).encode("utf-8")) + 1 > STATE_MAX_BYTES:
        # Rebuildable details may be discarded, never the actionable rows.
        # Compact in place: the running cycle retains references to these maps.
        signatures = state.get("readySignatures")
        if isinstance(signatures, dict):
            signatures.clear()
        records = state.get("records")
        if isinstance(records, dict):
            for value in records.values():
                if disposable_review(value):
                    for key in ("reason", "confidence", "signature", "preservedReady"):
                        value.pop(key, None)
        if len(json.dumps(state, indent=2).encode("utf-8")) + 1 > STATE_MAX_BYTES:
            raise MonitorStateError("State cannot be compacted safely; the previous readable checkpoint was retained.")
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
            raise PolicyPermissionError(
                "Preparation policy is unreadable: check the policy volume and shared group 1000."
            ) from error


def monitor_roles() -> tuple[bool, bool]:
    controller = os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1"
    preparation = os.environ.get("HEARALONG_PREPARE_ONLY") == "1"
    if controller and preparation:
        raise RuntimeError("Preparation and Arr control must use separate processes.")
    if not (controller or preparation) and os.environ.get("HEARALONG_PLUGIN_POLICY_PATH"):
        raise RuntimeError("Set exactly one plugin role to use managed policy.")
    return controller, preparation


def run_cycle(dry_run: bool = False, *, serviced: bool = False) -> dict[str, int]:
    controller, preparation = monitor_roles()
    if (controller or preparation) and not plugin_enabled("arr" if controller else "preparation"):
        return {"disabled": 1}
    if not controller:
        check_policy_permissions()
    if mismatch := mapping_error(MAPPINGS, CONFIG_PATH):
        if not dry_run:
            state = load_state()
            state["mappingError"] = mismatch
            checkpoint_state(state)
        print(
            json.dumps({"error": f"Preparation mapping mismatch: {mismatch}. Check HEARALONG_PREPARATION_MAPPINGS."}),
            flush=True,
        )
        return {"mappingBlocked": 1}
    # A legacy unsplit invocation cannot authorize controller changes.
    counts = monitor_cycle(dry_run, controller, preparation)
    if controller and not plugin_enabled("arr"):
        return counts
    if controller and not dry_run and not serviced:
        from arr_settings import process_settings

        process_settings(STATE_PATH.parent)
    if controller and not dry_run and os.environ.get("HEARALONG_COMPANION_SEARCH") == "1" and plugin_enabled("arr"):
        from companion_search import JOURNAL_PATH, MANIFEST_PATH, load_manifest, resume_pending

        if JOURNAL_PATH.is_file():
            counts.update(
                {
                    f"import_{key}": value
                    for key, value in resume_pending(load_manifest(MANIFEST_PATH), JOURNAL_PATH).items()
                }
            )
    if controller and not dry_run and plugin_enabled("arr"):
        from arr_inventory import inventory_options, publish_connections, run_inventory
        from ui_search_requests import tick

        publish_connections(STATE_PATH.parent)
        if not serviced:
            tick(receipt_state)
        from arr_sync import run_sync

        run_sync(STATE_PATH.parent)
        ongoing, backfill = inventory_options()
        if (ongoing or backfill) and plugin_enabled("arr"):
            counts.update(
                run_inventory(
                    ongoing=ongoing,
                    backfill=backfill,
                    authorized=lambda: plugin_enabled("arr") and inventory_options() == (ongoing, backfill),
                )
            )
        if os.environ.get("HEARALONG_MANAGE_LIBRARY_LINKS") == "1" and plugin_enabled("arr"):
            from library_links import run_library_links

            counts.update({f"library_links_{key}": value for key, value in run_library_links(apply=True).items()})
    return counts


def scheduled_pairs(pairs: list[tuple[Path, Path]], cursor: object, limit: int):
    start = (
        next((index for index, pair in enumerate(pairs) if str(pair[0]).casefold() > cursor), 0)
        if isinstance(cursor, str)
        else 0
    )
    for index in range(min(limit, len(pairs))):
        yield pairs[(start + index) % len(pairs)]


def run_preparation(pair: Pair, plan: Plan, cycle: Cycle, now: int) -> bool:
    cycle.remaining -= 1
    cycle.state["preparationCursor"] = str(pair.video).casefold()
    if plan.reservation:
        # Commit before launching the expensive job so a restart cannot
        # spend the same automatic attempt twice.
        previous = cycle.records[pair.source]
        previous["autoRetry"] = reserve_retry(plan.reservation, now)
        checkpoint_state(cycle.state)
        cycle.counts["automaticRetries"] += 1
    try:
        result = prepare_pair(pair.video, pair.companion, cycle.confidence, force=plan.action == "force")
        if result in {"prepared", "promoted-ready"}:
            cycle.counts["prepared"] += 1
        return True
    except StorageHold:
        if plan.reservation:
            cycle.records[pair.source]["autoRetry"] = plan.reservation
            cycle.counts["automaticRetries"] -= 1
        raise
    except PreparationError, OSError:
        cycle.counts["errors"] += 1
        return False


def record_review(cycle: Cycle, pair: Pair, review: dict, preserved: bool, attempted_at: int | None):
    previous = cycle.records.get(pair.source)
    if attempted_at is None and isinstance(previous, dict):
        attempted_at = previous.get("lastAttempt")
    cycle.records[pair.source] = {
        "signature": pair.signature,
        "reason": review.get("reason") or "Audio rendering needs review.",
        "confidence": review.get("confidence"),
        "preservedReady": preserved,
        "state": "review-required",
        "reviewRequired": True,
        **({"issueCode": "invalid-audio"} if review.get("state") == "ready" else {}),
        **({"lastAttempt": attempted_at} if attempted_at is not None else {}),
        **({"lastError": "Temporary audio preparation failure."} if review.get("localRetryEligible") is True else {}),
        **retry_fields(previous, review, cycle.automatic, int(time.time())),
    }
    cycle.counts["review"] += 1


def record_outcome(cycle: Cycle, pair: Pair, current, playable, *, failed: bool, attempted_at: int | None) -> str:
    proof = pair.generation
    if attempted_at is not None:
        # A job can run for minutes. Never acknowledge the pre-job snapshot.
        try:
            primary = pair.video.stat()
            proof = pair_generation(primary, pair.companion.stat())
        except OSError:
            cycle.counts["errors"] += 1
            return "needs-review"
        current = receipt_state(pair.receipt)
        playable = verified_ready_audio(pair.receipt, current, pair.source, primary, cycle.confidence)
    if not failed and playable and current.get("pairGeneration") == proof:
        cycle.records.pop(pair.source, None)
        cycle.signatures[pair.source] = pair.signature
        return "verified"

    preserved = bool(failed and playable)
    if preserved:
        current = receipt_state(attempt_path(pair.receipt))
    if current and current.get("sourcePath") == pair.source and current.get("state") in ("review-required", "ready"):
        record_review(cycle, pair, current, preserved, attempted_at)
    elif failed:
        # A failed write can leave no readable review receipt. Keep the
        # reservation and expose the failure instead of silently clearing it.
        previous = cycle.records.get(pair.source) or {}
        cycle.records[pair.source] = {
            **previous,
            "state": "review-required",
            "reviewRequired": True,
            "actionPending": False,
            "lastError": "Preparation did not publish a result.",
        }
        cycle.counts["review"] += 1
    return "needs-review"


@dataclass
class Cycle:
    state: dict
    counts: dict
    records: dict
    signatures: dict
    retries: RetryBatch
    confidence: float
    automatic: bool
    controller: bool
    dry_run: bool
    remaining: int
    budget: OutputBudget | None = None
    stale_holds: set[str] = field(default_factory=set)

    def storage_held(self, key: str) -> bool:
        if not self.budget:
            return False
        holds = self.state.get("storageHolds", {})
        required = holds.get(key, 0)
        if not required and len(holds) >= MAX_STORAGE_HOLDS:
            # Never drop a known reservation and start rendering it repeatedly.
            # Continue checking existing holds so new work resumes when space returns.
            self.budget.blocked = (
                "byte-limit"
                if self.budget.limit - self.budget.used < self.budget.status()["freeBytes"] - self.budget.reserve
                else "free-space"
            )
            return True
        if type(required) is int and required > 0:
            free = self.budget.status()["freeBytes"]
            if reason := self.budget.reason(required, free):
                self.budget.blocked = reason
                return True
        holds.pop(key, None)
        return False

    def process(self, pair: Pair):
        now = int(time.time())
        requests = self.retries.claim(issue_id(pair.source))
        current = receipt_state(pair.receipt)
        plan = plan_pair(
            pair,
            current,
            self.records.get(pair.source),
            self.signatures.get(pair.source),
            controller=self.controller,
            minimum_confidence=self.confidence,
            ending_path=ENDING_POLICY_PATH,
            requested=bool(requests),
            auto_available=self.automatic and not self.counts["automaticRetries"],
            can_prepare=self.remaining > 0 and not self.dry_run,
            now=now,
        )
        key = issue_id(json.dumps([pair.source, pair.generation])) if self.stale_holds else None
        if key and plan.action != "observe":
            self.stale_holds.discard(key)
        if plan.action == "queued":
            self.counts["preparationQueued"] += 1
            return
        attempted = plan.action in {"prepare", "force"}
        if attempted:
            key = key or issue_id(json.dumps([pair.source, pair.generation]))
            if self.storage_held(key):
                self.counts["preparationQueued"] += 1
                return
            try:
                failed = not run_preparation(pair, plan, self, now)
            except StorageHold as hold:
                if self.budget:
                    self.budget.blocked = hold.code
                    # Remember the exact size only when this render was too large.
                    # A replacement pair gets its own key and may fit immediately.
                    if hold.required > 512:
                        self.state.setdefault("storageHolds", {})[key] = hold.required
                self.counts["preparationQueued"] += 1
                return  # Don't acknowledge a manual retry or replace prior evidence.
        else:
            failed = plan.preserved
        outcome = record_outcome(
            self, pair, current, plan.last_good, failed=failed, attempted_at=now if attempted else None
        )
        if attempted:
            self.retries.finish(requests, outcome)

    def save(self):
        if not self.dry_run:
            if self.budget:
                self.state["storage"] = self.budget.status()
            checkpoint_state(self.state)
            self.retries.acknowledge()


def start_cycle(dry_run: bool, controller: bool, prepare_only: bool) -> Cycle:
    state = load_state()
    state.pop("healthError", None)
    state.pop("mappingError", None)
    records = state.setdefault("records", {})
    signatures = state.setdefault("readySignatures", {})
    outcomes = state.setdefault("retryOutcomes", {})
    counts = new_counts()
    counts["automaticRetries"] = 0
    counts["stagingCleaned"] = 0 if dry_run or controller else cleanup_abandoned_jobs(WORK_ROOT)
    retries = RetryBatch({} if dry_run or controller else retry_requests(), outcomes)
    automatic = prepare_only and not controller and os.environ.get("HEARALONG_AUTO_RETRY_PREPARATION") == "1"
    confidence = preparation_confidence() if prepare_only else 0.9
    if not controller and not dry_run and "readyCount" not in state:
        rebuild_ready_index(state, confidence, publish=True)
        checkpoint_state(state)
    return Cycle(
        state, counts, records, signatures, retries, confidence, automatic, controller, dry_run, MAX_PREPARATIONS
    )


def monitor_cycle(dry_run: bool, controller: bool, prepare_only: bool) -> dict[str, int]:
    if controller or dry_run or not OUTPUT_ROOT.is_dir():
        return process_cycle(start_cycle(dry_run, controller, prepare_only), prepare_only)
    with writer_batch(OUTPUT_ROOT) as budget:
        cycle = start_cycle(dry_run, controller, prepare_only)
        cycle.budget = budget
        holds = cycle.state.get("storageHolds", {})
        if not isinstance(holds, dict) or not all(type(value) is int and value > 0 for value in holds.values()):
            raise MonitorStateError("Invalid prepared-audio capacity reservations.")
        cycle.stale_holds = set(holds)
        return process_cycle(cycle, prepare_only)


def process_cycle(cycle: Cycle, prepare_only: bool) -> dict[str, int]:
    controller = cycle.controller
    discovered: set[str] = set()
    pairs = discover_pairs()
    cursor = cycle.state.get("controllerCursor" if controller else "preparationCursor")
    for video, companion in scheduled_pairs(pairs, cursor, 256 if controller else len(pairs)):
        if (controller or prepare_only) and not plugin_enabled("arr" if controller else "preparation"):
            cycle.save()
            return cycle.counts
        if controller:
            cycle.state["controllerCursor"] = str(video).casefold()
        cycle.counts["pairs"] += 1
        try:
            _, receipt, _, source = output_paths(video)
            discovered.add(source)
            pair = Pair.inspect(video, companion, receipt, source)
        except OSError:
            cycle.counts["errors"] += 1
            continue
        cycle.process(pair)

    if not controller or len(pairs) <= 256:
        expire_missing_records(cycle.records, discovered)
    if not controller:
        # Prune only after a complete scan, never when the plugin pauses midway.
        for key in cycle.stale_holds:
            cycle.state["storageHolds"].pop(key, None)
        cycle.counts["ready"] = rebuild_ready_index(
            cycle.state, cycle.confidence, discovered, publish=not cycle.dry_run
        )
    cycle.retries.finish_missing()
    cycle.save()
    return cycle.counts


def expire_missing_records(records: dict[str, object], discovered_sources: set[str]) -> None:
    for source_path, record in list(records.items()):
        if source_path in discovered_sources:
            continue
        # Keep historical action records for inspection, but never replay them.
        if isinstance(record, dict) and record.get("retainWithoutPair") is True:
            continue
        # A missing mount is not a new generation. Hide stale work while
        # absent, but preserve retry reservations and last-good attempts.
        if isinstance(record, dict) and ("autoRetry" in record or record.get("preservedReady")):
            record.update(reviewRequired=False, actionPending=False)
            continue
        records.pop(source_path, None)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--rebuild-ready-index",
        action="store_true",
        help="Recount prepared tracks without preparing media or processing pending jobs.",
    )
    args = parser.parse_args()
    if args.rebuild_ready_index:
        if os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1":
            parser.error("rebuild the index in the preparation worker, not the Arr controller")
        state = load_state()
        ready = rebuild_ready_index(state, preparation_confidence(), publish=not args.dry_run)
        print(json.dumps({"ready": ready}), flush=True)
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
    if capability == "arr" and not (args.once or args.dry_run):
        from controller_service import serve

        return serve(
            STATE_PATH.parent,
            INTERVAL,
            lambda: run_cycle(serviced=True),
            receipt_state,
            lambda: mapping_error(MAPPINGS, CONFIG_PATH) is None,
        )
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
        except (OSError, RuntimeError, ValueError, sqlite3.Error) as error:
            print(json.dumps({"error": str(error)}), flush=True)
            if args.once:
                return 1
        if args.once:
            return 0
        managed = bool(os.environ.get("HEARALONG_PLUGIN_POLICY_PATH"))
        if not managed:
            time.sleep(INTERVAL)
            continue

        deadline = time.monotonic() + INTERVAL
        while (remaining := deadline - time.monotonic()) > 0:
            time.sleep(min(5, remaining))
            if plugin_enabled(capability) != enabled_before:
                break


if __name__ == "__main__":
    raise SystemExit(main())
