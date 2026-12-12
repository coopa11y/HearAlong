"""Opt-in, read-only companion inventory. No Arr writes or search operations."""

from argparse import ArgumentParser
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import time

from arr_catalog import Catalog, ROLE_SUFFIX
from arr_topology import load_manifest, read_manifest_bindings
from aligned_artifacts import atomic_json
from search_journal import binding_pin


STATE = Path("/state/companion-inventory.sqlite")
MANIFEST = "/secrets/bindings.json"


def inventory_options():
    filename = os.environ.get("HEARALONG_INVENTORY_POLICY_FILE")
    if filename:
        try:
            path = Path(filename)
            if path.is_symlink():
                raise ValueError("The inventory policy path is linked.")
            with path.open("rb") as handle:
                raw = handle.read(4097)
            if len(raw) > 4096:
                raise ValueError("The inventory policy is too large.")
            policy = json.loads(raw)
            options = policy.get("options") if isinstance(policy, dict) and policy.get("version") == 1 else None
            if not isinstance(options, dict) or set(options) != {"ongoing", "backfill"} or any(type(value) is not bool for value in options.values()):
                raise ValueError("Invalid inventory policy; inventory was not started.")
            return options["ongoing"], options["backfill"]
        except FileNotFoundError:
            pass
    return tuple(os.environ.get(key) == "1" for key in ("HEARALONG_COMPANION_MONITOR", "HEARALONG_COMPANION_BACKFILL"))


def publish_connections(state_dir, manifest=MANIFEST):
    destination = state_dir / "arr-connections.json"
    try:
        bindings = read_manifest_bindings(load_manifest(manifest))
    except (OSError, ValueError, RuntimeError):
        bindings = {}
        if not destination.exists():
            return
    payload = {"version": 1, "connections": [
        {"role": role, "endpoint": binding[0], "libraryRoot": binding[2]} for role, binding in bindings.items()
    ]}
    try:
        if not destination.is_symlink() and destination.stat().st_size <= 8192 and json.loads(destination.read_bytes()) == payload:
            return
    except (OSError, ValueError):
        pass
    atomic_json(destination, payload)


def open_inventory(path, *, read_only=False):
    if path.is_symlink() or not path.parent.is_dir():
        raise ValueError("The private inventory path is unavailable.")
    if read_only:
        return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    return sqlite3.connect(path, timeout=5)


def initialize(db):
    db.execute("CREATE TABLE IF NOT EXISTS scan (kind TEXT PRIMARY KEY, pin TEXT NOT NULL, cursor INTEGER NOT NULL,"
               " sweep INTEGER NOT NULL)")
    db.execute("CREATE TABLE IF NOT EXISTS inventory (identity TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL,"
               " ongoing INTEGER NOT NULL, backfill INTEGER NOT NULL, sweep INTEGER NOT NULL, observed INTEGER NOT NULL,"
               " label TEXT NOT NULL DEFAULT '')")
    if not any(row[1] == "label" for row in db.execute("PRAGMA table_info(inventory)")):
        db.execute("ALTER TABLE inventory ADD COLUMN label TEXT NOT NULL DEFAULT ''")
    db.execute("CREATE INDEX IF NOT EXISTS inventory_kind ON inventory(kind, sweep)")


def read_cursor(db, kind, pin):
    row = db.execute("SELECT pin, cursor, sweep FROM scan WHERE kind = ?", (kind,)).fetchone()
    if row is None:
        return 0, 0
    if row[0] != pin:
        raise ValueError("The Arr binding changed; review the old inventory before initializing a new one.")
    return row[1], row[2]


def verified_inventory_rebinds(previous, verified):
    updates = []
    for kind, suffix in ROLE_SUFFIX.items():
        roles = (f"primary_{suffix}", f"ad_{suffix}")
        if all(role in previous and role in verified and previous[role][3:5] == verified[role][3:5]
               for role in roles):
            updates.append((binding_pin(verified, roles), kind, binding_pin(previous, roles)))
    return updates


def apply_inventory_rebinds(path, updates):
    """Replay safely: only an old, matching pin can be advanced."""
    if not path.is_file():
        return
    with closing(open_inventory(path)) as db, db:
        initialize(db)
        db.executemany("UPDATE scan SET pin=? WHERE kind=? AND pin=?", updates)


def rebind_verified_inventory(path, previous, verified):
    apply_inventory_rebinds(path, verified_inventory_rebinds(previous, verified))


def save_batch(db, kind, pin, cursor, sweep, rows, next_cursor, done, ongoing, backfill):
    with db:
        db.execute("BEGIN IMMEDIATE")
        if read_cursor(db, kind, pin) != (cursor, sweep):
            return False
        now = int(time.time())
        db.executemany(
            "INSERT INTO inventory (identity, kind, state, ongoing, backfill, sweep, observed, label)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(identity) DO UPDATE SET"
            " state=excluded.state, label=excluded.label, ongoing=(inventory.ongoing OR"
            " (excluded.ongoing AND inventory.state='ineligible')), backfill=(inventory.backfill OR excluded.backfill),"
            " sweep=excluded.sweep, observed=excluded.observed",
            [(identity, kind, state, int(ongoing and sweep > 0), int(backfill), sweep, now, label)
             for identity, state, label in rows],
        )
        if done:
            db.execute("DELETE FROM inventory WHERE kind = ? AND sweep < ?", (kind, sweep))
        db.execute("INSERT OR REPLACE INTO scan VALUES (?, ?, ?, ?)", (kind, pin, next_cursor, sweep + int(done)))
        return True


def run_inventory(*, ongoing, backfill, path=STATE, manifest=MANIFEST):
    if not (ongoing or backfill):
        return {}
    bindings = read_manifest_bindings(load_manifest(manifest))
    counts = {}
    with closing(open_inventory(path)) as db:
        initialize(db)
        for kind, suffix in ROLE_SUFFIX.items():
            roles = (f"primary_{suffix}", f"ad_{suffix}")
            if not all(role in bindings for role in roles):
                continue
            pin = binding_pin(bindings, roles)
            cursor, sweep = read_cursor(db, kind, pin)
            rows, next_cursor, done = Catalog(bindings, kind).batch(cursor)
            if save_batch(db, kind, pin, cursor, sweep, rows, next_cursor, done, ongoing, backfill):
                counts[f"inventory_{kind}_observed"] = len(rows)
                counts[f"inventory_{kind}_pass_complete"] = int(done)
    return counts


def report(path, after, limit, mode):
    column = {"ongoing": "ongoing", "backfill": "backfill"}[mode]
    if not 1 <= limit <= 100:
        raise ValueError("Report page size must be between 1 and 100.")
    with closing(open_inventory(path, read_only=True)) as db:
        rows = db.execute(f"SELECT identity, state, observed FROM inventory WHERE {column}=1 AND identity > ?"
                          " AND state NOT IN ('imported', 'ineligible') ORDER BY identity LIMIT ?", (after, limit))
        return [{"identity": identity, "state": state, "observedAt": observed} for identity, state, observed in rows]


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("ongoing", "backfill"))
    parser.add_argument("--after", default="")
    parser.add_argument("--limit", type=int, default=50)
    args = parser.parse_args()
    print(json.dumps({"readOnly": True, "findings": report(STATE, args.after, args.limit, args.mode)}))


if __name__ == "__main__":
    main()
