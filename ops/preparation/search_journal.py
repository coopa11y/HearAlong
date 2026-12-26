"""Durable reservations and read-only Arr import handoff scheduling."""

import json
import sqlite3
import time
from contextlib import closing, contextmanager
from hashlib import sha256
from typing import NamedTuple

from imported_pairs import mount_identity


class SearchHeld(RuntimeError):
    """The reservation cannot safely run with the current Arr configuration."""


class Reservation(NamedTuple):
    pin: str
    record: int
    attempt: str | None
    collection_scope: str | None
    records: str | None


def binding_pin(bindings, roles, *, credentials=True):
    proof = []
    for role in roles:
        if role not in bindings:
            raise SearchHeld("The original Arr pair is unavailable. Restore both connections; do not resubmit.")
        endpoint, credential_hash, root, local, marker, _ = bindings[role]
        info = local.stat()
        digest = credential_hash if credentials else None
        proof.append([role, endpoint, digest, root, str(local), marker, info.st_dev, info.st_ino])
    return sha256(json.dumps(proof, separators=(",", ":")).encode()).hexdigest()


def connect(path):
    if not path.parent.is_dir() or path.is_symlink():
        raise SearchHeld("The private controller state mount is unavailable.")
    return sqlite3.connect(path, timeout=5)


@contextmanager
def submission_guard(path):
    """Serialize the reserve-to-send boundary with recovery, even across CLI processes."""
    # A separate, empty SQLite file lets a killed process release its lock without
    # holding the journal or the request queue open across provider preflight.
    with closing(connect(path.with_name(path.name + ".dispatch"))) as lock:
        lock.execute("PRAGMA busy_timeout=0")
        try:
            lock.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as error:
            if error.sqlite_errorcode != sqlite3.SQLITE_BUSY:
                raise
            yield False
            return
        yield True


def schema(db):
    db.execute("CREATE TABLE IF NOT EXISTS submitted (identity TEXT PRIMARY KEY, command_id INTEGER)")
    known = {row[1] for row in db.execute("PRAGMA table_info(submitted)")}
    for name, definition in (
        ("binding_pin", "TEXT"),
        ("arr_record", "INTEGER"),
        ("handoff", "TEXT NOT NULL DEFAULT 'pending'"),
        ("next_check", "INTEGER NOT NULL DEFAULT 0"),
        ("attempt_id", "TEXT"),
        ("previous_attempt", "TEXT"),
        ("previous_command", "INTEGER"),
        ("collection_scope", "TEXT"),
        ("record_ids", "TEXT"),
        ("collected_pin", "TEXT"),
    ):
        if name not in known:
            db.execute(f"ALTER TABLE submitted ADD COLUMN {name} {definition}")
    db.execute("CREATE INDEX IF NOT EXISTS reserved_attempts ON submitted(handoff) WHERE handoff='reserved'")


@contextmanager
def interrupted_reservations(path, after):
    """Reconcile a bounded batch; publish queue status before releasing the private hold."""
    if not path.is_file() or path.is_symlink():
        yield []
        return
    with submission_guard(path) as free, closing(connect(path)) as db, db:
        if not free:
            yield []
            return
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA synchronous=FULL")
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        rows = db.execute(
            """SELECT rowid, identity, binding_pin, command_id, attempt_id, previous_attempt FROM submitted
            WHERE handoff='reserved' AND binding_pin IS NOT NULL AND rowid>?
            AND ((command_id IS NULL AND previous_command IS NULL AND previous_attempt IS NULL)
                 OR (command_id=previous_command AND command_id>0 AND previous_attempt IS NOT NULL
                     AND attempt_id IS NOT NULL))
            ORDER BY rowid LIMIT 16""",
            (after,),
        ).fetchall()
        db.executemany(
            """UPDATE submitted SET handoff=CASE WHEN command_id IS NULL THEN 'not-submitted' ELSE 'miss' END,
               attempt_id=coalesce(previous_attempt, attempt_id), previous_attempt=NULL, previous_command=NULL
               WHERE rowid=? AND handoff='reserved'""",
            ((row[0],) for row in rows),
        )
        yield rows


def release_cli_reservation(path, identity):
    with submission_guard(path) as free:
        if free and path.is_file():
            with closing(connect(path)) as db, db:
                db.execute("BEGIN IMMEDIATE")
                schema(db)
                result = db.execute(
                    """UPDATE submitted SET handoff='not-submitted' WHERE identity=? AND handoff='reserved'
                    AND command_id IS NULL AND attempt_id IS NULL AND previous_command IS NULL
                    AND previous_attempt IS NULL AND binding_pin IS NOT NULL""",
                    (identity,),
                )
                if result.rowcount:
                    return
        raise SearchHeld("Cannot prove an interrupted, unsent search. Check Arr activity; do not resubmit.")


def reserve(path, identity, pin, record, *, retry_command=None, attempt_id=None):
    with closing(connect(path)) as db, db:
        db.execute("PRAGMA synchronous = FULL")
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        if retry_command is not None:
            if type(retry_command) is not int or not 0 < retry_command <= 2147483647:
                raise SearchHeld("A retry requires a confirmed command ID.")
            # Keep the old command until dispatch. A rejected retry must never look
            # like a first, never-sent search to a manual submitter or another worker.
            row = db.execute(
                """
                UPDATE submitted SET handoff='reserved', previous_command=command_id, previous_attempt=attempt_id,
                    attempt_id=?
                WHERE identity=? AND handoff='miss' AND command_id=? AND binding_pin=? AND arr_record=?
            """,
                (attempt_id, identity, retry_command, pin, record),
            )
            if row.rowcount != 1:
                raise SearchHeld("The prior search no longer matches this companion and command.")
            return
        # Only an explicitly cancelled, never-sent reservation can be claimed again.
        # A concurrent claimant, an interrupted reservation or an uncertain send stays locked.
        row = db.execute(
            """
            INSERT INTO submitted (identity, binding_pin, arr_record, handoff, attempt_id) VALUES (?, ?, ?, 'reserved', ?)
            ON CONFLICT(identity) DO UPDATE SET binding_pin=excluded.binding_pin, arr_record=excluded.arr_record,
                handoff='reserved', next_check=0, attempt_id=excluded.attempt_id
            WHERE submitted.handoff='not-submitted' AND submitted.command_id IS NULL
        """,
            (identity, pin, record, attempt_id),
        )
        if row.rowcount != 1:
            raise SearchHeld("This target was already reserved. Check Arr command history; it will not be resubmitted.")


def exists(path, identity, *, for_submission=False):
    if path.is_symlink():
        raise SearchHeld("The private controller state path is linked.")
    if not path.is_file():
        return False
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
        if for_submission and "handoff" in {row[1] for row in db.execute("PRAGMA table_info(submitted)")}:
            row = db.execute("SELECT handoff, command_id FROM submitted WHERE identity = ?", (identity,)).fetchone()
            return row is not None and row != ("not-submitted", None)
        return bool(db.execute("SELECT 1 FROM submitted WHERE identity = ?", (identity,)).fetchone())


def acknowledge(path, identity, command):
    with closing(connect(path)) as db, db:
        db.execute("UPDATE submitted SET command_id = ? WHERE identity = ?", (command, identity))


def mark_dispatching(path, identity, *, retry_command=None, collection_scope=None, records=None):
    with closing(connect(path)) as db, db:
        db.execute("PRAGMA synchronous = FULL")
        row = db.execute(
            "UPDATE submitted SET handoff='pending', command_id=NULL, next_check=0, "
            "previous_command=NULL, previous_attempt=NULL, collection_scope=?, record_ids=? "
            "WHERE identity=? AND handoff='reserved' AND command_id IS ?",
            (collection_scope, records, identity, retry_command),
        )
        if row.rowcount != 1:
            raise SearchHeld("The search reservation is no longer eligible to submit.")


def check_binding(path, identity, pin, *, collection_scope=None):
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        row = db.execute(
            """SELECT handoff, binding_pin, arr_record, attempt_id, collection_scope, record_ids
               FROM submitted WHERE identity = ?""",
            (identity,),
        ).fetchone()
    if not row:
        raise SearchHeld("No companion search has been reserved for this title.")
    handoff, *details = row
    reservation = Reservation(*details)
    if not reservation.pin or type(reservation.record) is not int:
        raise SearchHeld("The reservation has no matching Arr binding. Review it without resubmitting.")
    if handoff in {"reserved", "not-submitted"}:
        raise SearchHeld("This search was stopped before submission. No import handoff is authorized.")
    if handoff == "miss":
        raise SearchHeld("The confirmed search ended without a grab. No import handoff is authorized.")
    if handoff not in {"pending", "held", "collected"}:
        raise SearchHeld("The search has no import handoff. Review it without resubmitting.")
    # Only an explicit collection can accept new credentials. A legacy
    # reservation cannot prove its original roots or both Arr record IDs.
    if reservation.pin != pin and (
        not collection_scope or collection_scope != reservation.collection_scope or not reservation.records
    ):
        raise SearchHeld(
            "The reservation has no matching Arr binding or lacks the original storage and record proof. "
            "Check the original connections and import; do not resubmit."
        )
    return reservation


def import_binding(bindings, roles):
    # Completed imports follow the physical library, not a particular credential.
    # Sending searches still requires the stricter binding_pin.
    primary, companion = roles
    proof = []
    for role in (primary, companion):
        endpoint, _, root, local, marker, _ = bindings[role]
        proof.append([role, endpoint, root, mount_identity(local, marker)])
    scope = sha256(json.dumps(proof, separators=(",", ":")).encode()).hexdigest()
    return "v1:" + scope, proof[0][-1], proof[1][-1]


def refresh_import_bindings(path, scopes):
    if not path.is_file():
        return
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='import_bindings'").fetchone():
            return
        for kind, current in db.execute("SELECT kind,scope FROM import_bindings").fetchall():
            if current != scopes.get(kind):
                db.execute("UPDATE import_bindings SET scope=? WHERE kind=?", (scopes.get(kind), kind))


def complete(path, identity, kind, primary, companion, *, pin, binding, reservation):
    scope, primary_id, companion_id = binding
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS import_bindings (kind TEXT PRIMARY KEY, scope TEXT)")
        db.execute("INSERT OR IGNORE INTO import_bindings VALUES (?, ?)", (kind, scope))
        if db.execute("SELECT scope FROM import_bindings WHERE kind=?", (kind,)).fetchone() != (scope,):
            raise SearchHeld("The active library changed during collection. No pair was published.")
        changed = db.execute(
            """UPDATE submitted SET handoff='collected', collected_pin=?
               WHERE identity=? AND binding_pin=? AND arr_record=? AND attempt_id IS ?
               AND collection_scope IS ? AND record_ids IS ? AND handoff IN ('pending','held','collected')""",
            (pin, identity, *reservation),
        )
        if not changed.rowcount:
            raise SearchHeld("The search reservation changed during collection. No pair was published.")
        db.execute(
            "CREATE TABLE IF NOT EXISTS imported (identity TEXT PRIMARY KEY, kind TEXT, primary_rel TEXT, companion_rel TEXT)"
        )
        columns = {row[1] for row in db.execute("PRAGMA table_info(imported)")}
        for name in ("scope", "primary_root", "companion_root"):
            if name not in columns:
                # Legacy filenames do not identify their original roots. Never adopt them on migration.
                db.execute(f"ALTER TABLE imported ADD COLUMN {name} TEXT")
        db.execute(
            """INSERT OR REPLACE INTO imported
               (identity,kind,primary_rel,companion_rel,scope,primary_root,companion_root)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (identity, kind, primary, companion, scope, primary_id, companion_id),
        )


def pending(path, limit=4):
    if path.is_symlink() or not path.is_file():
        return []
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        return [
            row[0]
            for row in db.execute(
                "SELECT identity FROM submitted WHERE handoff = 'pending' AND binding_pin IS NOT NULL "
                "AND next_check <= ? ORDER BY next_check, rowid LIMIT ?",
                (int(time.time()), limit),
            )
        ]


def defer(path, identity, held=False):
    with closing(connect(path)) as db, db:
        db.execute(
            "UPDATE submitted SET handoff = ?, next_check = ? WHERE identity = ? AND handoff = 'pending'",
            ("held" if held else "pending", int(time.time()) + 60, identity),
        )


def cancel_unsent(path, identity, *, retry_command=None):
    with closing(connect(path)) as db, db:
        db.execute("PRAGMA synchronous = FULL")
        rollback = "not-submitted" if retry_command is None else "miss"
        row = db.execute(
            """UPDATE submitted SET handoff=?, attempt_id=coalesce(previous_attempt,attempt_id),
               previous_command=NULL, previous_attempt=NULL WHERE identity=? AND handoff='reserved' AND command_id IS ?""",
            (rollback, identity, retry_command),
        )
        return row.rowcount == 1
