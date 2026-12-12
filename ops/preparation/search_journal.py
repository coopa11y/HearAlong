"""Durable reservations and read-only Arr import handoff scheduling."""
from contextlib import closing
from hashlib import sha256
import json
import sqlite3
import time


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
    ):
        if name not in known:
            db.execute(f"ALTER TABLE submitted ADD COLUMN {name} {definition}")


def reserve(path, identity, pin, record):
    with closing(connect(path)) as db, db:
        db.execute("PRAGMA synchronous = FULL")
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        row = db.execute("INSERT OR IGNORE INTO submitted (identity, binding_pin, arr_record, handoff) VALUES (?, ?, ?, 'reserved')",
                         (identity, pin, record))
        if row.rowcount != 1:
            raise SearchHeld("This target was already reserved. Check Arr command history; it will not be resubmitted.")


def exists(path, identity):
    if path.is_symlink():
        raise SearchHeld("The private controller state path is linked.")
    if not path.is_file():
        return False
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)) as db:
        return bool(db.execute("SELECT 1 FROM submitted WHERE identity = ?", (identity,)).fetchone())


def acknowledge(path, identity, command):
    with closing(connect(path)) as db, db:
        db.execute("UPDATE submitted SET command_id = ? WHERE identity = ?", (command, identity))


def mark_dispatching(path, identity):
    with closing(connect(path)) as db, db:
        db.execute("PRAGMA synchronous = FULL")
        row = db.execute("UPDATE submitted SET handoff = 'pending' WHERE identity = ? AND handoff = 'reserved'", (identity,))
        if row.rowcount != 1:
            raise SearchHeld("The search reservation is no longer eligible to submit.")


def check_binding(path, identity, pin):
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        row = db.execute("SELECT binding_pin, arr_record, handoff FROM submitted WHERE identity = ?", (identity,)).fetchone()
    if not row:
        raise SearchHeld("No companion search has been reserved for this title.")
    if row[0] != pin or type(row[1]) is not int:
        raise SearchHeld("The reservation has no matching Arr binding. Review it without resubmitting.")
    if row[2] in {"reserved", "not-submitted"}:
        raise SearchHeld("This search was stopped before submission. No import handoff is authorized.")
    return row[1]


def complete(path, identity, kind, primary, companion):
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS imported (identity TEXT PRIMARY KEY, kind TEXT, primary_rel TEXT, companion_rel TEXT)")
        db.execute("INSERT OR REPLACE INTO imported VALUES (?, ?, ?, ?)", (identity, kind, primary, companion))
        db.execute("UPDATE submitted SET handoff = 'collected' WHERE identity = ?", (identity,))


def pending(path, limit=4):
    if path.is_symlink() or not path.is_file():
        return []
    with closing(connect(path)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        schema(db)
        return [row[0] for row in db.execute(
            "SELECT identity FROM submitted WHERE handoff = 'pending' AND binding_pin IS NOT NULL "
            "AND next_check <= ? ORDER BY next_check, rowid LIMIT ?", (int(time.time()), limit))]


def defer(path, identity, held=False):
    with closing(connect(path)) as db, db:
        db.execute("UPDATE submitted SET handoff = ?, next_check = ? WHERE identity = ? AND handoff = 'pending'",
                   ("held" if held else "pending", int(time.time()) + 60, identity))


def cancel_unsent(path, identity):
    with closing(connect(path)) as db, db:
        db.execute("UPDATE submitted SET handoff = 'not-submitted' WHERE identity = ? AND handoff = 'reserved'", (identity,))
