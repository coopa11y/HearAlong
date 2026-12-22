"""Release a retry only on positive evidence, never on timeout or inactivity."""

import sqlite3
from contextlib import closing

import companion_search as search
import schedule_arr
import search_journal
from schedule_policy import DAY


def prove_miss(bindings, identity, pin, command, sent):
    # Never trust a command ID from the shared request queue in isolation.
    with closing(search_journal.connect(search.JOURNAL_PATH)) as private, private:
        row = private.execute(
            "SELECT handoff FROM submitted WHERE identity=? AND binding_pin=? AND command_id=?",
            (identity, pin, command),
        ).fetchone()
        if not row or row[0] not in ("pending", "miss"):
            return False
        if row[0] == "miss":
            return True  # Recover after interruption between the two commits.
        if not schedule_arr.eligible(bindings, identity, sent, command):
            return False
        private.execute("PRAGMA synchronous=FULL")
        updated = private.execute(
            "UPDATE submitted SET handoff='miss' WHERE identity=? AND binding_pin=? "
            "AND command_id=? AND handoff='pending'",
            (identity, pin, command),
        )
        return updated.rowcount == 1


def confirm_misses(db, bindings, pins, now):
    rows = db.execute(
        """SELECT a.identity,a.pin,a.command,a.sent FROM schedule_attempts a
        JOIN search_requests r ON a.identity=r.identity AND a.pin=r.binding_pin
        WHERE a.command IS NOT NULL AND a.missed=0 AND r.phase IN ('waiting-import','no-match')
        AND ((a.identity GLOB 'tmdb:*' AND a.pin=?) OR (a.identity GLOB 'tvdb:*' AND a.pin=?))
        AND a.checked<=? AND a.sent>=? ORDER BY a.checked, a.sent LIMIT 4""",
        (pins.get("movie"), pins.get("episode"), now - 60, now - DAY),
    ).fetchall()
    for identity, pin, command, sent in rows:
        with db:
            db.execute(
                "UPDATE schedule_attempts SET checked=? WHERE identity=? AND command=?", (now, identity, command)
            )
        try:
            if not prove_miss(bindings, identity, pin, command, sent):
                continue
        except OSError, ValueError, RuntimeError, sqlite3.Error:
            continue  # Unknown result; retain the original reservation and import tracking.
        with db:
            changed = db.execute(
                "UPDATE schedule_attempts SET missed=1 WHERE identity=? AND pin=? AND command=?",
                (identity, pin, command),
            )
            if changed.rowcount:
                db.execute(
                    "UPDATE search_requests SET phase='no-match', updated=? "
                    "WHERE identity=? AND binding_pin=? AND phase='waiting-import'",
                    (now, identity, pin),
                )
