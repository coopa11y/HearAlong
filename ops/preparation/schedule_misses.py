"""Release a retry only on positive evidence, never on timeout or inactivity."""

import sqlite3
from contextlib import closing

import companion_search as search
import schedule_arr
import search_journal
from schedule_policy import DAY


def prove_miss(bindings, attempt, now):
    # Never trust a command ID from the shared request queue in isolation.
    identity, pin, command, attempt_id, sent = attempt
    if not attempt_id or type(command) is not int or not 0 < command <= 2147483647:
        return False
    key = (identity, pin, command, attempt_id)
    with closing(search_journal.connect(search.JOURNAL_PATH)) as private, private:
        row = private.execute(
            "SELECT handoff FROM submitted WHERE identity=? AND binding_pin=? AND command_id=? AND attempt_id=?",
            key,
        ).fetchone()
        if not row or row[0] not in ("pending", "miss"):
            return False
        if row[0] == "miss":
            return True  # A previously committed proof survives any time offline.
        if not 0 <= now - sent <= DAY or not schedule_arr.eligible(bindings, identity, sent, command):
            return False
        private.execute("PRAGMA synchronous=FULL")
        updated = private.execute(
            "UPDATE submitted SET handoff='miss' WHERE identity=? AND binding_pin=? "
            "AND command_id=? AND attempt_id=? AND handoff='pending'",
            key,
        )
        return updated.rowcount == 1


def pending_attempts(db, pins, now):
    # Keep the recovery lane separate: old rows must never use up the live query budget.
    for start, end in ((now - DAY, now), (0, now - DAY - 1)):
        yield from db.execute(
            """SELECT a.identity,a.pin,a.command,a.attempt_id,a.sent FROM schedule_attempts a
            JOIN search_requests r ON a.identity=r.identity AND a.pin=r.binding_pin AND a.sent=r.created
            WHERE a.command IS NOT NULL AND a.attempt_id IS NOT NULL AND a.missed=0
            AND r.phase IN ('waiting-import','no-match')
            AND ((a.identity GLOB 'tmdb:*' AND a.pin=?) OR (a.identity GLOB 'tvdb:*' AND a.pin=?))
            AND a.checked<=? AND a.sent BETWEEN ? AND ? ORDER BY a.checked, a.sent LIMIT 4""",
            (pins.get("movie"), pins.get("episode"), now - 60, start, end),
        ).fetchall()


def confirm_misses(db, bindings, pins, now):
    for attempt in pending_attempts(db, pins, now):
        identity, pin, _, _, sent = attempt
        with db:
            checked = db.execute(
                """UPDATE schedule_attempts SET checked=?
                   WHERE identity=? AND pin=? AND command=? AND attempt_id=? AND sent=? AND missed=0""",
                (now, *attempt),
            )
        try:
            if not checked.rowcount or not prove_miss(bindings, attempt, now):
                continue
        except OSError, ValueError, RuntimeError, sqlite3.Error:
            continue  # Unknown result; retain the original reservation and import tracking.
        with db:
            changed = db.execute(
                """UPDATE schedule_attempts SET missed=1
                   WHERE identity=? AND pin=? AND command=? AND attempt_id=? AND sent=? AND missed=0""",
                attempt,
            )
            if changed.rowcount:
                db.execute(
                    "UPDATE search_requests SET phase='no-match', updated=? "
                    "WHERE identity=? AND binding_pin=? AND created=? AND phase='waiting-import'",
                    (now, identity, pin, sent),
                )
