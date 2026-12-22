"""A resumable, read-only inventory view. Never use its rows to authorize a write."""

import json
import time
from dataclasses import dataclass
from hashlib import sha256

from arr_catalog import BATCH_SIZES
from arr_client import ArrApiError


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS inventory_progress (
        kind TEXT PRIMARY KEY, pin TEXT NOT NULL, digest TEXT, total INTEGER DEFAULT 0,
        checked INTEGER DEFAULT 0, held INTEGER DEFAULT 0, example TEXT DEFAULT '',
        state TEXT NOT NULL, last_good INTEGER, retry INTEGER DEFAULT 0)""")
    if not any(row[1] == "uncertain" for row in db.execute("PRAGMA table_info(inventory_progress)")):
        db.execute("ALTER TABLE inventory_progress ADD COLUMN uncertain INTEGER NOT NULL DEFAULT 0")
    db.execute("""CREATE TABLE IF NOT EXISTS inventory_view (
        kind TEXT, external INTEGER, records TEXT, PRIMARY KEY(kind, external))""")


def reset(db, kind):
    db.execute("DELETE FROM inventory_view WHERE kind=?", (kind,))
    db.execute("DELETE FROM inventory_progress WHERE kind=?", (kind,))


def due(db, kind, pin, continuing):
    row = db.execute("SELECT state,retry FROM inventory_progress WHERE kind=? AND pin=?", (kind, pin)).fetchone()
    if row and row[1] > int(time.time()):
        return False
    return not continuing or bool(row and row[0] in ("scanning", "unavailable", "rate-limited", "unknown"))


def delayed(db, kind, pin, error):
    reason = "rate-limited" if isinstance(error, ArrApiError) and error.status == 429 else "unavailable"
    with db:
        db.execute(
            """INSERT INTO inventory_progress(kind,pin,state,retry) VALUES(?,?,?,?)
                      ON CONFLICT(kind) DO UPDATE SET state=excluded.state,retry=excluded.retry
                      WHERE inventory_progress.pin=excluded.pin""",
            (kind, pin, reason, int(time.time()) + 60),
        )


def projection(title):
    return {key: title.get(key) for key in ("id", "title", "year", "monitored", "hasFile")}


def fingerprint(left, right):
    result = sha256()
    for key in sorted(left):
        # Only compare the matched titles, not unrelated companion-only additions.
        for title in (left[key], right.get(key)):
            value = (key, title.get("path"), projection(title)) if title else None
            result.update(json.dumps(value, sort_keys=True, separators=(",", ":")).encode())
    return result.hexdigest()


def records(catalog, left, right):
    for key, primary in left.items():
        companion = right.get(key)
        try:
            catalog.validate_path(catalog.primary, primary)
            if companion:
                catalog.validate_path(catalog.companion, companion)
        except ValueError:
            yield catalog.kind, key, None
            continue
        # No provider paths, credentials or release metadata in shared storage.
        yield catalog.kind, key, json.dumps([projection(primary), projection(companion) if companion else None])


def start(db, catalog, pin, cursor):
    kind = catalog.kind
    left, right = catalog.titles(catalog.primary), catalog.titles(catalog.companion)
    digest = fingerprint(left, right)
    with db:
        db.execute("BEGIN IMMEDIATE")
        scan = db.execute("SELECT pin,cursor FROM scan WHERE kind=?", (kind,)).fetchone()
        if scan and scan != (pin, cursor):
            raise ValueError("Inventory binding changed before snapshot.")
        if cursor:  # Pre-snapshot versions have no proof for the first part of a scan.
            db.execute("UPDATE scan SET cursor=0 WHERE kind=?", (kind,))
            db.execute("UPDATE inventory SET sweep=-1 WHERE kind=?", (kind,))
        db.execute("DELETE FROM inventory_view WHERE kind=?", (kind,))
        db.executemany("INSERT INTO inventory_view VALUES(?,?,?)", records(catalog, left, right))
        db.execute(
            """INSERT INTO inventory_progress(kind,pin,digest,total,state) VALUES(?,?,?,?,'scanning')
            ON CONFLICT(kind) DO UPDATE SET pin=excluded.pin,digest=excluded.digest,total=excluded.total,
                checked=0,held=0,example='',state='scanning',retry=0,uncertain=0""",
            (kind, pin, digest, len(left)),
        )
    return digest, 0


@dataclass
class Slice:
    cursor: int
    next_cursor: int
    rows: list
    held: list
    checked: int
    state: str
    uncertain: bool

    def publish(self, db, kind, now):
        if self.state != "scanning":
            db.execute("DELETE FROM inventory_view WHERE kind=?", (kind,))
            if self.state != "complete":
                # Incomplete observations remain visible. They cannot count as
                # proof of presence during the next complete pass.
                db.execute("UPDATE inventory SET sweep=-1 WHERE kind=?", (kind,))
        for identity in self.held:
            db.execute(
                "UPDATE inventory SET state='invalid-path' WHERE identity GLOB ?",
                (identity + (":*" if kind == "series" else ""),),
            )
        db.execute(
            """UPDATE inventory_progress SET checked=checked+?, held=held+?,
            example=CASE WHEN example='' THEN ? ELSE example END, state=?, retry=?, uncertain=?,
            digest=CASE WHEN ?='scanning' THEN digest END,
            last_good=CASE WHEN ?='complete' THEN ? ELSE last_good END WHERE kind=?""",
            (
                self.checked,
                len(self.held),
                self.held[0] if self.held else "",
                self.state,
                now + 60 if self.state == "unknown" else 0,
                self.uncertain,
                self.state,
                self.state,
                now,
                kind,
            ),
        )


def read_slice(db, catalog, pin, cursor):
    kind = catalog.kind
    progress = db.execute(
        "SELECT digest,held,uncertain FROM inventory_progress WHERE kind=? AND pin=?", (kind, pin)
    ).fetchone()
    digest, prior_holds, uncertain = progress or (None, 0, False)
    if not digest:
        digest, prior_holds = start(db, catalog, pin, cursor)
        uncertain = False
        cursor = 0
    size = BATCH_SIZES[kind]
    batch = db.execute(
        """SELECT external,records FROM inventory_view
        WHERE kind=? AND external>? ORDER BY external LIMIT ?""",
        (kind, cursor, size + 1),
    ).fetchall()
    rows, held = [], []
    for key, data in batch[:size]:
        if data is None:
            held.append(f"tmdb:{key}" if kind == "movie" else f"tvdb:{key}")
            if kind == "movie":
                rows.append((f"tmdb:{key}", "invalid-path", ""))
            continue
        rows.extend(catalog.observed_media(key, *json.loads(data)))
    # Finish the snapshot so a single malformed file flag cannot starve later
    # titles. Never retire old rows until a fresh pass confirms every file state.
    uncertain = bool(uncertain) or any(state == "unknown" for _, state, _ in rows)
    state = "scanning"
    if len(batch) <= size:
        state = "complete"
        if uncertain:
            state = "unknown"
        elif held or prior_holds:
            state = "invalid-path"
        elif cursor and digest != fingerprint(catalog.titles(catalog.primary), catalog.titles(catalog.companion)):
            state = "changed"
    next_cursor = batch[size - 1][0] if state == "scanning" else 0
    return Slice(cursor, next_cursor, rows, held, min(len(batch), size), state, uncertain)
