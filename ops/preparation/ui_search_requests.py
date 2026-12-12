"""Bridge confirmed administrator requests to the existing Arr search workflow."""
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import time

import companion_search as search
from imported_pairs import mounted_file
from prepare import MEDIA_EXTENSIONS, MAPPINGS, attempt_path, output_paths, pair_generation, ready_audio_path
from search_journal import binding_pin, connect as journal_connect

WAIT_LIMIT = 24 * 60 * 60
REQUEST_EXPIRY = 10 * 60


def target(identity):
    namespace, *parts = identity.split(":")
    if (namespace, len(parts)) not in (("tmdb", 1), ("tvdb", 3)):
        raise ValueError("Invalid requested title.")
    kind = "movie" if namespace == "tmdb" else "episode"
    values = tuple(map(int, parts))
    if search.search_identity(kind, *values) != identity:
        raise ValueError("Invalid requested title.")
    return kind, values


def schema(db):
    db.executescript("""
        CREATE TABLE IF NOT EXISTS search_requests (
          identity TEXT PRIMARY KEY, phase TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
          binding_pin TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS search_requests_status ON search_requests(phase, updated);
        CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS search_bindings (kind TEXT PRIMARY KEY, pin TEXT NOT NULL);
    """)


def meta(db, key, default=0):
    row = db.execute("SELECT value FROM search_meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else default


def mark(db, key, value):
    db.execute("INSERT OR REPLACE INTO search_meta VALUES (?,?)", (key, value))


def set_phase(db, identity, phase, now):
    with db:
        db.execute("UPDATE search_requests SET phase=?, updated=? WHERE identity=?", (phase, now, identity))


def published_bindings(manifest):
    bindings = search.read_manifest_bindings(manifest)
    result = {}
    for kind in ("movie", "episode"):
        roles = search.target_roles(kind)
        if all(role in bindings for role in roles):
            result[kind] = binding_pin(bindings, roles)
    return result


def claim(db, now, pins):
    with db:
        db.execute("BEGIN IMMEDIATE")
        mark(db, "heartbeat", now if pins else 0)
        db.execute("DELETE FROM search_bindings")
        db.executemany("INSERT INTO search_bindings VALUES (?,?)", pins.items())
        db.execute("UPDATE search_requests SET phase='review', updated=? WHERE phase='queued' AND created<?",
                   (now, now - REQUEST_EXPIRY))
        if now - meta(db, "lastDispatch") < 60:
            return None
        if db.execute("SELECT count(*) FROM search_requests WHERE phase='waiting-import' AND created>=?",
                      (now - WAIT_LIMIT,)).fetchone()[0] >= 4:
            return None
        row = db.execute("SELECT identity, binding_pin FROM search_requests WHERE phase='queued' LIMIT 1").fetchone()
        if row is None:
            return None
        db.execute("UPDATE search_requests SET phase='dispatching', updated=? WHERE identity=?", (now, row[0]))
        mark(db, "lastDispatch", now)
        return row


def preparation_phase(pair, read_receipt):
    kind, primary_rel, companion_rel = pair
    roots = [(row[1], row[4]) for row in MAPPINGS if row[-1] == {"movie": "movie", "episode": "series"}.get(kind)]
    if len(roots) != 1:
        return "review"
    primary = mounted_file(roots[0][0], primary_rel, MEDIA_EXTENSIONS)
    companion = mounted_file(roots[0][1], companion_rel, MEDIA_EXTENSIONS)
    if not primary or not companion:
        return "review"
    _, receipt_path, _, source = output_paths(primary)
    generation = pair_generation(primary.stat(), companion.stat())
    ready = read_receipt(receipt_path)
    if ready and ready.get("sourcePath") == source and ready.get("pairGeneration") == generation:
        if ready_audio_path(receipt_path, ready):
            return "ready"
        if ready.get("state") == "review-required":
            return "review"
    attempted = read_receipt(attempt_path(receipt_path))
    if (attempted and attempted.get("state") == "review-required" and attempted.get("sourcePath") == source
            and attempted.get("pairGeneration") == generation):
        return "review"
    return "preparing"


def journal_phase(identity, pin, read_receipt):
    state = search.JOURNAL_PATH
    if not state.is_file() or state.is_symlink():
        return "review"
    # Inspect only the existing journal. Status never reserves or resends a search.
    with closing(sqlite3.connect(state.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema = OFF")
        columns = {item[1] for item in db.execute("PRAGMA table_info(submitted)")}
        if not {"handoff", "binding_pin"} <= columns:
            return "review"
        row = db.execute("SELECT handoff, binding_pin FROM submitted WHERE identity=?", (identity,)).fetchone()
        if not row or row[1] != pin:
            return "review"
        if row[0] == "pending":
            return "waiting-import"
        if row[0] != "collected":
            return "review"
        pair = db.execute("SELECT kind, primary_rel, companion_rel FROM imported WHERE identity=?", (identity,)).fetchone()
        return preparation_phase(pair, read_receipt) if pair else "review"


def update_status(db, read_receipt, now):
    rows = db.execute("""SELECT identity, created, phase, binding_pin FROM search_requests
                         WHERE phase IN ('dispatching','waiting-import','preparing')
                         OR (phase='review' AND created>=?) ORDER BY updated, rowid LIMIT 16""",
                      (now - WAIT_LIMIT,)).fetchall()
    for identity, created, before, pin in rows:
        try:
            phase = journal_phase(identity, pin, read_receipt)
        except (OSError, sqlite3.Error):
            continue
        except (RuntimeError, ValueError):
            phase = "review"
        if before == "review" and phase != "ready":
            phase = "review"
        if phase in ("waiting-import", "preparing") and now - created > WAIT_LIMIT:
            phase = "review"
        set_phase(db, identity, phase, now)


def tick(read_receipt):
    configured = os.environ.get("HEARALONG_COMPANION_SEARCH_REQUEST_DB")
    if (not configured or os.environ.get("HEARALONG_UI_COMPANION_SEARCH") != "1" or not search.companion_search_enabled()
            or os.environ.get("HEARALONG_ARR_PAIR_DB") != str(search.JOURNAL_PATH)):
        return
    path = Path(configured)
    if not path.is_absolute() or path.parent.resolve(strict=True) != path.parent:
        raise ValueError("The search request database requires a private mount.")
    with closing(journal_connect(path)) as db:
        db.execute("PRAGMA trusted_schema = OFF")
        db.execute("PRAGMA synchronous = FULL")
        schema(db)
        now = int(time.time())
        update_status(db, read_receipt, now)  # Reconcile interrupted dispatches; never submit them again.
        try:
            manifest = search.load_manifest(search.MANIFEST_PATH)
            pins = published_bindings(manifest)
        except (OSError, ValueError, RuntimeError):
            manifest, pins = None, {}
        request = claim(db, now, pins)
        if request:
            identity, pin = request
            try:
                kind, values = target(identity)
                if pins.get(kind) == pin and manifest:
                    search.submit(manifest, search.JOURNAL_PATH, kind, *values, expected_pin=pin)
            except (OSError, RuntimeError, ValueError, sqlite3.Error):
                pass  # The existing journal distinguishes reserved, sent/uncertain and rejected.
            update_status(db, read_receipt, int(time.time()))
        if now - meta(db, "lastCollect") >= 60 and db.execute(
                "SELECT 1 FROM search_requests WHERE phase='waiting-import' LIMIT 1").fetchone():
            with db:
                mark(db, "lastCollect", now)
            if manifest:
                search.resume_pending(manifest, search.JOURNAL_PATH)
                update_status(db, read_receipt, int(time.time()))
