"""One bounded controller step. No timer, extra service or network access when off."""

import sqlite3
import time
from dataclasses import replace

import companion_search as search
import schedule_arr
from schedule_candidates import select_candidates
from schedule_dispatch import Dispatch, available
from schedule_misses import confirm_misses
from schedule_policy import load_policy
from schedule_state import capacity, due, progress, publish, start
from ui_search_requests import REQUEST_EXPIRY

FAILURES = (OSError, ValueError, RuntimeError, sqlite3.Error, TypeError, KeyError, OverflowError)


def current_policy(db, now):
    policy = load_policy(db)
    if not policy or not due(db, policy, now):
        return None
    if policy.requested and not 0 <= now - policy.requested < REQUEST_EXPIRY:
        with db:
            db.execute("UPDATE search_schedule SET requested=0 WHERE id=1 AND revision=?", (policy.revision,))
        policy = replace(policy, requested=0)
    return policy


def begin(db, policy, now):
    with db:
        db.execute("BEGIN IMMEDIATE")
        if load_policy(db) != policy:
            return None
        run = progress(db, policy, now)
        if run.running:
            return run
        if run.next_run(policy, now) != now:
            return None
        db.execute("DELETE FROM schedule_deferred WHERE until_at<=?", (now,))
        return start(db, policy, now)


def finish(db, policy, now):
    with db:
        db.execute("BEGIN IMMEDIATE")
        run = progress(db, policy, now)
        if load_policy(db) == policy and run.running:
            run.running = False
            run.save(db)


def step(db, policy, manifest, bindings, now, clock_offset):
    selection = select_candidates(db, policy, now)
    if selection is None:
        return publish(db, policy, now, "inventory")
    downloads = schedule_arr.active_downloads(bindings)
    run = progress(db, policy, now)
    if policy.window(now) != now:
        finish(db, policy, now)
        return publish(db, policy, now, "window", selection, downloads)
    reason = capacity(db, policy, now, downloads)
    if not reason and not available(bindings, policy):
        reason = "space"
    if reason or run.next_run(policy, now) != now:
        return publish(db, policy, now, reason or "waiting", selection, downloads)
    run = begin(db, policy, now)
    if not run:
        return
    policy = replace(policy, requested=0)
    choices = selection.ordered(run, policy)
    if not choices:
        finish(db, policy, now)
        return publish(db, policy, now, "empty", selection, downloads)
    dispatch = Dispatch(db, policy, now, bindings, choices[0], clock_offset)
    dispatch.submit(manifest)
    selection = select_candidates(db, policy, now)
    reason = dispatch.reason
    if reason == "running" and selection and not selection.ordered(progress(db, policy, now), policy):
        finish(db, policy, now)
        reason = "complete"
    publish(db, policy, now, reason, selection, downloads)


def run_schedule(db, manifest, pins, now):
    # Preserve the fractional start time through preflight. Policy and status
    # timestamps still use whole seconds.
    clock_offset = now - time.monotonic()
    now = int(now)
    policy = None
    try:
        policy = current_policy(db, now)
        if not policy:
            return
        if not policy.options["enabled"]:
            return publish(db, policy, now, "off")
        if not manifest or not policy.approved(pins) or not search.companion_search_enabled():
            return publish(db, policy, now, "connection")
        bindings = search.read_manifest_bindings(manifest)
        confirm_misses(db, bindings, policy.pins, now)
        if policy.paused:
            return publish(db, policy, now, "paused", select_candidates(db, policy, now))
        step(db, policy, manifest, bindings, now, clock_offset)
    except FAILURES:
        # The manual queue must continue even if schedule records or live reads fail.
        if policy:
            try:
                publish(db, policy, now, "unavailable")
            except FAILURES:
                pass  # An absent/stale controller report is itself an unavailable state.
