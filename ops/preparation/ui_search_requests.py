"""Bridge confirmed administrator requests to the existing Arr search workflow."""

import math
import os
import sqlite3
import time
from contextlib import closing
from pathlib import Path

import companion_search as search
from imported_pairs import ACTIVE_IMPORTS, mapped_roots, resolve_pair
from preparation_config import minimum_confidence
from preparation_track import read_preparation_policy
from prepare import MAPPINGS, MEDIA_EXTENSIONS, attempt_path, output_paths, pair_generation
from ready_index import verified_ready_audio
from search_journal import binding_pin, interrupted_reservations
from search_journal import connect as journal_connect

WAIT_LIMIT = 24 * 60 * 60
REVIEW_INTERVAL = 5 * 60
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
        DROP INDEX IF EXISTS search_requests_recent;
        CREATE INDEX IF NOT EXISTS search_requests_recent_status ON search_requests(
          (phase IN ('queued','dispatching','waiting-import','delivery-unknown','preparing')) DESC, created DESC
        );
        CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS search_bindings (kind TEXT PRIMARY KEY, pin TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS search_collection_history (identity TEXT PRIMARY KEY, original_pin TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS search_schedule (
          id INTEGER PRIMARY KEY, revision TEXT NOT NULL, options TEXT NOT NULL, pins TEXT NOT NULL,
          paused INTEGER NOT NULL, requested INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS schedule_report (id INTEGER PRIMARY KEY, revision TEXT NOT NULL, report TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS schedule_deferred (identity TEXT PRIMARY KEY, until_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS schedule_attempts (
          identity TEXT PRIMARY KEY, pin TEXT NOT NULL, sent INTEGER NOT NULL, attempts INTEGER NOT NULL,
          command INTEGER, missed INTEGER DEFAULT 0, checked INTEGER DEFAULT 0, attempt_id TEXT
        );
        CREATE TABLE IF NOT EXISTS schedule_progress (
          id INTEGER PRIMARY KEY, revision TEXT NOT NULL, started INTEGER NOT NULL, running INTEGER NOT NULL,
          movie INTEGER NOT NULL, episode INTEGER NOT NULL, skipped INTEGER NOT NULL
        );
    """)
    if not any(column[1] == "attempt_id" for column in db.execute("PRAGMA table_info(schedule_attempts)")):
        db.execute("ALTER TABLE schedule_attempts ADD COLUMN attempt_id TEXT")


def meta(db, key, default=0):
    row = db.execute("SELECT value FROM search_meta WHERE key=?", (key,)).fetchone()
    return row[0] if row else default


def mark(db, key, value):
    db.execute("INSERT OR REPLACE INTO search_meta VALUES (?,?)", (key, value))


def dispatch_due(db, now):
    return now - meta(db, "lastDispatch") >= 60


def record_dispatch(db, sent_at):
    # The queue stores whole seconds. Never shorten the interval by rounding down.
    mark(db, "lastDispatch", math.ceil(sent_at))


def authorize_manual(db, identity, pin):
    # Claiming the queue item only reserves it. Charge the shared interval after
    # provider checks, in the same pre-transport hook used by scheduled commands.
    with db:
        db.execute("BEGIN IMMEDIATE")
        claimed = db.execute(
            "SELECT created FROM search_requests WHERE identity=? AND binding_pin=? AND phase='dispatching'",
            (identity, pin),
        ).fetchone()
        now = time.time()
        if not claimed or now - claimed[0] > REQUEST_EXPIRY or not dispatch_due(db, now):
            return False
        record_dispatch(db, now)
        return True


def set_phase(db, identity, phase, now):
    with db:
        db.execute("UPDATE search_requests SET phase=?, updated=? WHERE identity=?", (phase, now, identity))


def publish_ready(db, identity, original_pin, active_pin, now):
    # The server displays readiness only for the current connection. Preserve
    # the request's original pin for every subsequent private journal check.
    with db:
        if original_pin != active_pin:
            db.execute("INSERT OR IGNORE INTO search_collection_history VALUES (?,?)", (identity, original_pin))
        db.execute(
            "UPDATE search_requests SET phase='ready', updated=?, binding_pin=? WHERE identity=?",
            (now, active_pin, identity),
        )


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
        db.execute(
            "UPDATE search_requests SET phase='unsent', updated=? WHERE phase='queued' AND created<?",
            (now, now - REQUEST_EXPIRY),
        )
        if not dispatch_due(db, now):
            return None
        if (
            db.execute(
                "SELECT count(*) FROM search_requests WHERE phase IN ('waiting-import','delivery-unknown') AND created>=?",
                (now - WAIT_LIMIT,),
            ).fetchone()[0]
            >= 4
        ):
            return None
        row = db.execute("SELECT identity, binding_pin FROM search_requests WHERE phase='queued' LIMIT 1").fetchone()
        if row is None:
            return None
        db.execute("UPDATE search_requests SET phase='dispatching', updated=? WHERE identity=?", (now, row[0]))
        return row


def preparation_phase(pair, read_receipt):
    files = resolve_pair(pair, mapped_roots(MAPPINGS), MEDIA_EXTENSIONS)
    if not files:
        return "review"
    primary, companion = files
    _, receipt_path, _, source = output_paths(primary)
    primary_stat = primary.stat()
    generation = pair_generation(primary_stat, companion.stat())
    ready = read_receipt(receipt_path)
    if ready and ready.get("sourcePath") == source and ready.get("pairGeneration") == generation:
        if ready.get("state") == "ready":
            policy = read_preparation_policy(
                Path(os.environ.get("HEARALONG_WORKER_POLICY_FILE", "/worker-policy/policy.json"))
            )
            threshold = policy[0] if policy else minimum_confidence()
            return "ready" if verified_ready_audio(receipt_path, ready, source, primary_stat, threshold) else "review"
        if ready.get("state") == "review-required":
            return "review"
    attempted = read_receipt(attempt_path(receipt_path))
    if (
        attempted
        and attempted.get("state") == "review-required"
        and attempted.get("sourcePath") == source
        and attempted.get("pairGeneration") == generation
    ):
        return "review"
    return "preparing"


def journal_phase(identity, pin, read_receipt, active_pin):
    state = search.JOURNAL_PATH
    if not state.is_file() or state.is_symlink():
        return "review"
    # Inspect only the existing journal. Status never reserves or resends a search.
    with closing(sqlite3.connect(state.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema = OFF")
        columns = {item[1] for item in db.execute("PRAGMA table_info(submitted)")}
        if not {"handoff", "binding_pin", "command_id"} <= columns:
            return "review"
        collected_pin = "collected_pin" if "collected_pin" in columns else "NULL"
        row = db.execute(
            f"SELECT handoff, binding_pin, command_id, {collected_pin} FROM submitted WHERE identity=?", (identity,)
        ).fetchone()
        if not row or row[1] != pin:
            return "review"
        if row[0] == "not-submitted" and row[2] is None:
            return "unsent"
        if row[0] == "pending":
            return "waiting-import" if type(row[2]) is int and row[2] > 0 else "delivery-unknown"
        if row[0] == "miss":
            return "no-match"
        if row[0] != "collected":
            return "review"
        # Only an explicit collection under new credentials can establish
        # current readiness for a request dispatched on the old connection.
        if not active_pin or active_pin not in (pin, row[3]):
            return "review"
        if not any(col[1] == "scope" for col in db.execute("PRAGMA table_info(imported)")):
            return "review"
        pair = db.execute(ACTIVE_IMPORTS + " AND i.identity=?", (identity,)).fetchone()
        return preparation_phase(pair[1:], read_receipt) if pair else "review"


def record_interruptions(db, now):
    if now - meta(db, "lastReservationCheck") < 60:
        return
    with interrupted_reservations(search.JOURNAL_PATH, meta(db, "reservationCursor")) as rows, db:
        mark(db, "lastReservationCheck", now)
        mark(db, "reservationCursor", rows[-1][0] if len(rows) == 16 else 0)
        for _, identity, pin, command, attempt, previous in rows:
            if command is None:
                # Never put a stopped search back in the queue without fresh confirmation.
                db.execute(
                    """INSERT INTO search_requests VALUES(?, 'unsent', ?, ?, ?)
                    ON CONFLICT(identity) DO UPDATE SET phase='unsent',updated=excluded.updated
                    WHERE phase IN ('dispatching', 'review') AND binding_pin=excluded.binding_pin""",
                    (identity, now, now, pin),
                )
            else:
                # A retry may have replaced the original attempt in the queue. Keep
                # any charged budget and cooldown, but restore the confirmed miss.
                restored = db.execute(
                    """UPDATE schedule_attempts SET command=?,attempt_id=?,missed=1
                    WHERE identity=? AND pin=? AND command IS NULL AND attempt_id=?""",
                    (command, previous, identity, pin, attempt),
                )
                if restored.rowcount:
                    db.execute(
                        """UPDATE search_requests SET phase='no-match',updated=?
                        WHERE identity=? AND binding_pin=? AND phase IN ('dispatching','review')""",
                        (now, identity, pin),
                    )


def recover_acknowledgement(db, identity, pin, created):
    # A retry reservation still contains the previous command until transport.
    # Never adopt it, or an acknowledgement from another attempt or binding.
    attempt = db.execute(
        "SELECT attempt_id FROM schedule_attempts WHERE identity=? AND pin=? AND sent=? AND command IS NULL",
        (identity, pin, created),
    ).fetchone()
    path = search.JOURNAL_PATH
    if not attempt or not attempt[0] or not path.is_file() or path.is_symlink():
        return
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as journal:
        journal.execute("PRAGMA trusted_schema=OFF")
        if not any(row[1] == "attempt_id" for row in journal.execute("PRAGMA table_info(submitted)")):
            return
        ack = journal.execute(
            """SELECT command_id FROM submitted WHERE identity=? AND binding_pin=? AND attempt_id=?
               AND handoff IN ('pending', 'collected', 'miss')""",
            (identity, pin, attempt[0]),
        ).fetchone()
    if ack and type(ack[0]) is int and 0 < ack[0] <= 2147483647:
        with db:
            db.execute(
                "UPDATE schedule_attempts SET command=? WHERE identity=? AND pin=? AND attempt_id=? AND command IS NULL",
                (ack[0], identity, pin, attempt[0]),
            )


def update_status(db, read_receipt, now, pins=None):
    rows = db.execute("""SELECT identity, created, phase, binding_pin FROM search_requests
                         WHERE phase IN ('dispatching','waiting-import','delivery-unknown','preparing')
                         ORDER BY updated, rowid LIMIT 16""").fetchall()
    # Give late imports and manual repairs their own bounded, rotating read budget.
    # They must never starve new work or authorize another search.
    rows.extend(
        db.execute(
            """SELECT identity, created, phase, binding_pin FROM search_requests
                              WHERE phase='review' AND updated<=? ORDER BY updated, rowid LIMIT 4""",
            (now - REVIEW_INTERVAL,),
        )
    )
    rows.extend(
        db.execute(
            """SELECT identity, created, phase, binding_pin FROM search_requests
                              WHERE phase IN ('ready','previously-ready') AND updated<=?
                              ORDER BY updated, rowid LIMIT 4""",
            (now - 60,),
        )
    )
    for identity, created, before, pin in rows:
        historic = before in ("ready", "previously-ready")
        kind = "movie" if identity.startswith("tmdb:") else "episode"
        active_pin = pin if pins is None else pins.get(kind)
        if historic:
            original = db.execute(
                "SELECT original_pin FROM search_collection_history WHERE identity=?", (identity,)
            ).fetchone()
            if original:
                pin = original[0]
        try:
            if before == "dispatching":
                recover_acknowledgement(db, identity, pin, created)
            phase = journal_phase(identity, pin, read_receipt, active_pin)
            if (
                phase == "waiting-import"
                and db.execute(
                    "SELECT 1 FROM schedule_attempts WHERE identity=? AND pin=? AND sent=? AND command IS NULL",
                    (identity, pin, created),
                ).fetchone()
            ):
                phase = "delivery-unknown"
        except OSError, sqlite3.Error:
            set_phase(db, identity, "previously-ready" if historic else before, now)
            continue
        except RuntimeError, ValueError:
            phase = "review"
        if before == "review" and phase != "ready":
            phase = "review"
        if historic and phase != "ready":
            phase = "previously-ready"
        if phase in ("waiting-import", "delivery-unknown", "preparing") and now - created > WAIT_LIMIT:
            phase = "review"
        if phase == "ready" and active_pin:
            publish_ready(db, identity, pin, active_pin, now)
        else:
            set_phase(db, identity, phase, now)


def tick(read_receipt):
    configured = os.environ.get("HEARALONG_COMPANION_SEARCH_REQUEST_DB")
    if (
        not configured
        or os.environ.get("HEARALONG_UI_COMPANION_SEARCH") != "1"
        or not search.companion_search_enabled()
        or os.environ.get("HEARALONG_ARR_PAIR_DB") != str(search.JOURNAL_PATH)
    ):
        return
    path = Path(configured)
    if not path.is_absolute() or path.parent.resolve(strict=True) != path.parent:
        raise ValueError("The search request database requires a private mount.")
    with closing(journal_connect(path)) as db:
        db.execute("PRAGMA trusted_schema = OFF")
        db.execute("PRAGMA synchronous = FULL")
        schema(db)
        now = int(time.time())
        try:
            manifest = search.load_manifest(search.MANIFEST_PATH)
            pins = published_bindings(manifest)
        except OSError, ValueError, RuntimeError:
            manifest, pins = None, {}
        record_interruptions(db, now)
        update_status(db, read_receipt, now, pins)  # Reconcile interruptions; never submit them again.
        request = claim(db, now, pins)
        if request:
            identity, pin = request
            try:
                kind, values = target(identity)
                if pins.get(kind) == pin and manifest:
                    search.submit(
                        manifest,
                        search.JOURNAL_PATH,
                        kind,
                        *values,
                        expected_pin=pin,
                        authorize=lambda: authorize_manual(db, identity, pin),
                    )
                else:
                    set_phase(db, identity, "unsent", now)
            except search.NotSubmitted:
                set_phase(db, identity, "unsent", now)
            except OSError, RuntimeError, ValueError, sqlite3.Error:
                pass  # The existing journal distinguishes reserved, sent/uncertain and rejected.
            update_status(db, read_receipt, int(time.time()), pins)
        if (
            now - meta(db, "lastCollect") >= 60
            and db.execute(
                "SELECT 1 FROM search_requests WHERE phase IN ('waiting-import','delivery-unknown') LIMIT 1"
            ).fetchone()
        ):
            with db:
                mark(db, "lastCollect", now)
            if manifest:
                search.resume_pending(manifest, search.JOURNAL_PATH)
                update_status(db, read_receipt, int(time.time()), pins)
        from search_schedule import run_schedule

        run_schedule(db, manifest, pins, time.time())
