"""Final admission, durable accounting and dispatch through the shared search journal."""

import shutil
import sqlite3
import time
from dataclasses import dataclass, field
from uuid import uuid4

import companion_search as search
import schedule_arr
from schedule_candidates import Candidate, select_candidates
from schedule_policy import DAY, PROVIDERS, Policy, load_policy
from schedule_state import capacity, progress, usage
from ui_search_requests import mark, meta, record_dispatch, target


def available(bindings, policy):
    minimum = policy.options["minFreeGB"] * 10**9
    return all(shutil.disk_usage(bindings["ad_" + PROVIDERS[kind]][3]).free >= minimum for kind in policy.pins)


def account(db, item, policy, run, sent_at, attempt_id):
    now = int(sent_at)
    pin = policy.pins[item.kind]
    db.execute(
        "INSERT OR REPLACE INTO search_requests VALUES(?, 'dispatching', ?, ?, ?)", (item.identity, now, now, pin)
    )
    db.execute(
        """INSERT INTO schedule_attempts(identity,pin,sent,attempts,attempt_id) VALUES(?,?,?,1,?)
        ON CONFLICT(identity) DO UPDATE SET sent=excluded.sent,attempts=attempts+1,attempt_id=excluded.attempt_id,
        command=NULL,missed=0,checked=0""",
        (item.identity, pin, now, attempt_id),
    )
    setattr(run, item.kind, getattr(run, item.kind) + 1)
    run.save(db)
    mark(db, "scheduleUsed", usage(db, now) + 1)
    mark(db, "scheduleDay", max(now // DAY, meta(db, "scheduleDay", -1)))
    record_dispatch(db, sent_at)


@dataclass
class Dispatch:
    db: sqlite3.Connection
    policy: Policy
    now: int
    bindings: dict
    item: Candidate
    clock_offset: float
    reason: str = "running"
    reserved: bool = False
    attempt_id: str = field(default_factory=lambda: uuid4().hex)

    def authorize(self):
        # Do not hold SQLite locks over network calls. A pause during preflight wins.
        downloads = schedule_arr.active_downloads(self.bindings)
        if not available(self.bindings, self.policy):
            self.reason = "space"
            return False
        with self.db as db:
            db.execute("BEGIN IMMEDIATE")
            if load_policy(db) != self.policy or not search.companion_search_enabled():
                return False
            sent_at = self.clock_offset + time.monotonic()
            sent = int(sent_at)
            if self.policy.window(sent) != sent:
                self.reason = "window"
                return False
            run = progress(db, self.policy, sent)
            blocked = capacity(db, self.policy, sent, downloads)
            if blocked or not run.running:
                self.reason = blocked or "waiting"
                return False
            selection = select_candidates(db, self.policy, self.now, only=self.item.identity)
            if not selection or self.item not in selection.ordered(run, self.policy):
                self.reason = "inventory"
                return False
            account(db, self.item, self.policy, run, sent_at, self.attempt_id)
            self.now = sent
        self.reserved = True
        return True

    def defer(self):
        with self.db as db:
            db.execute("BEGIN IMMEDIATE")
            if load_policy(db) != self.policy:
                return
            run = progress(db, self.policy, self.now)
            run.skipped += 1
            run.save(db)
            db.execute(
                "INSERT OR REPLACE INTO schedule_deferred VALUES(?, ?)",
                (self.item.identity, self.now + self.policy.options["intervalHours"] * 3600),
            )

    def submit(self, manifest):
        try:
            kind, values = target(self.item.identity)
        except ValueError:
            self.defer()
            return
        try:
            eligible = schedule_arr.eligible(self.bindings, self.item.identity, max(0, self.item.since), None)
            if not self.item.command and search.journal.exists(
                search.JOURNAL_PATH, self.item.identity, for_submission=True
            ):
                eligible = False
        except search.TitleUnavailable, search.journal.SearchHeld, schedule_arr.TitleReview:
            # Skip stale inventory, not a provider outage or an unverifiable queue.
            self.defer()
            return
        if not eligible:
            self.defer()
            return
        try:
            result = search.submit(
                manifest,
                search.JOURNAL_PATH,
                kind,
                *values,
                expected_pin=self.policy.pins[kind],
                retry_command=self.item.command,
                authorize=self.authorize,
                attempt_id=self.attempt_id,
            )
        except search.NotSubmitted as error:
            # submit() wraps preflight failures to prove the command was not sent.
            # Keep our place when a shared check (e.g. queue transport) failed.
            if not self.reserved and self.reason == "running":
                if isinstance(error.__cause__, search.TitleUnavailable):
                    self.defer()
                else:
                    self.reason = "unavailable"
            return
        except search.journal.SearchHeld:
            if not self.reserved and self.reason == "running":
                self.defer()
            return
        with self.db as db:
            db.execute(
                "UPDATE schedule_attempts SET command=? WHERE identity=? AND attempt_id=?",
                (result["commandId"], self.item.identity, self.attempt_id),
            )
            db.execute(
                "UPDATE search_requests SET phase='waiting-import' WHERE identity=? AND phase='dispatching'",
                (self.item.identity,),
            )
