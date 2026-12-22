"""Durable reservations and read-only Arr import handoff scheduling."""

import json
import sqlite3
import time
from contextlib import closing
from hashlib import sha256

from imported_pairs import mount_identity


class SearchHeld(RuntimeError):
    """The reservation cannot safely run with the current Arr configuration."""


def binding_pin(bindings, roles):
    proof = []
    for role in roles:
        endpoint, credential_hash, root, local, marker, _ = bindings[role]
        info = local.stat()
        proof.append([role, endpoint, credential_hash, root, str(local), marker, info.st_dev, info.st_ino])
    return sha256(json.dumps(proof, separators=(",", ":")).encode()).hexdigest()


def connect(path):
    if not path.parent.is_dir() or path.is_symlink():
        raise SearchHeld("The private controller state mount is unavailable.")
    return sqlite3.connect(path, timeout=5)


def schema(db):
    db.execute("CREATE TABLE IF NOT EXISTS submitted (identity TEXT PRIMARY KEY, command_id INTEGER)")
    known = {row[1] for row in db.execute("PRAGMA table_info(submitted)")}
    for name, definition in (
        ("binding_pin", "TEXT"),
        ("arr_record", "INTEGER"),
        ("handoff", "TEXT NOT NULL DEFAULT 'pending'"),
        ("next_check", "INTEGER NOT NULL DEFAULT 0"),
        ("attempt_id", "TEXT"),
    ):
        if name not in known:
            db.execute(f"ALTER TABLE submitted ADD COLUMN {name} {definition}")
    db.execute("CREATE INDEX IF NOT EXISTS reserved_attempts ON submitted(handoff) WHERE handoff='reserved'")


def interrupted_reservations(path, after):
    """Read the bounded gap between private reservation and shared accounting."""
    if not path.is_file() or path.is_symlink():
        return []
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        if not any(row[1] == "attempt_id" for row in db.execute("PRAGMA table_info(submitted)")):
            return []
        return db.execute(
            """SELECT rowid, identity, binding_pin FROM submitted
            WHERE handoff='reserved' AND attempt_id IS NOT NULL AND rowid>? ORDER BY rowid LIMIT 16""",
            (after,),
        ).fetchall()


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
                UPDATE submitted SET handoff='reserved', attempt_id=?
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


def mark_dispatching(path, identity, *, retry_command=None):
    with closing(connect(path)) as db, db:
        db.execute("PRAGMA synchronous = FULL")
        row = db.execute(
            "UPDATE submitted SET handoff='pending', command_id=NULL, next_check=0 "
            "WHERE identity=? AND handoff='reserved' AND command_id IS ?",
            (identity, retry_command),
        )
        if row.rowcount != 1:
            raise SearchHeld("The search reservation is no longer eligible to submit.")


def check_binding(path, identity, pin):
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        row = db.execute(
            "SELECT binding_pin, arr_record, handoff FROM submitted WHERE identity = ?", (identity,)
        ).fetchone()
    if not row:
        raise SearchHeld("No companion search has been reserved for this title.")
    if row[0] != pin or type(row[1]) is not int:
        raise SearchHeld("The reservation has no matching Arr binding. Review it without resubmitting.")
    if row[2] in {"reserved", "not-submitted"}:
        raise SearchHeld("This search was stopped before submission. No import handoff is authorized.")
    if row[2] == "miss":
        raise SearchHeld("The confirmed search ended without a grab. No import handoff is authorized.")
    return row[1]


def import_binding(bindings, roles):
    # Completed imports follow the physical library, not a particular credential.
    # Reservations and pending searches still require the stricter binding_pin.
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


def complete(path, identity, kind, primary, companion, *, pin, binding):
    scope, primary_id, companion_id = binding
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS import_bindings (kind TEXT PRIMARY KEY, scope TEXT)")
        db.execute("INSERT OR IGNORE INTO import_bindings VALUES (?, ?)", (kind, scope))
        if db.execute("SELECT scope FROM import_bindings WHERE kind=?", (kind,)).fetchone() != (scope,):
            raise SearchHeld("The active library changed during collection. No pair was published.")
        changed = db.execute(
            """UPDATE submitted SET handoff='collected'
               WHERE identity=? AND binding_pin=? AND handoff IN ('pending','held','collected')""",
            (identity, pin),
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
            "UPDATE submitted SET handoff=? WHERE identity=? AND handoff='reserved' AND command_id IS ?",
            (rollback, identity, retry_command),
        )
        return row.rowcount == 1
