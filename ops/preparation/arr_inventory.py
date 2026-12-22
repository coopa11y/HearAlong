"""Opt-in, read-only companion inventory. No Arr writes or search operations."""

import json
import os
import sqlite3
import time
from argparse import ArgumentParser
from contextlib import closing
from pathlib import Path

import inventory_sweep
from aligned_artifacts import atomic_json
from arr_catalog import ROLE_SUFFIX, Catalog
from arr_topology import load_manifest, read_manifest_bindings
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
            if (
                not isinstance(options, dict)
                or set(options) != {"ongoing", "backfill"}
                or any(type(value) is not bool for value in options.values())
            ):
                raise ValueError("Invalid inventory policy; inventory was not started.")
            return options["ongoing"], options["backfill"]
        except FileNotFoundError:
            pass
    return tuple(os.environ.get(key) == "1" for key in ("HEARALONG_COMPANION_MONITOR", "HEARALONG_COMPANION_BACKFILL"))


def publish_connections(state_dir, manifest=None):
    from companion_search import MANIFEST_PATH, refresh_imports

    destination = state_dir / "arr-connections.json"
    try:
        bindings = read_manifest_bindings(load_manifest(manifest or MANIFEST_PATH))
    except OSError, ValueError, RuntimeError:
        bindings = {}
        if not destination.exists():
            refresh_imports({})
            return
    refresh_imports(bindings)
    payload = {
        "version": 1,
        "connections": [
            {"role": role, "endpoint": binding[0], "libraryRoot": binding[2]} for role, binding in bindings.items()
        ],
    }
    try:
        if (
            not destination.is_symlink()
            and destination.stat().st_size <= 8192
            and json.loads(destination.read_bytes()) == payload
        ):
            return
    except OSError, ValueError:
        pass
    atomic_json(destination, payload)


def open_inventory(path, *, read_only=False):
    if path.is_symlink() or not path.parent.is_dir():
        raise ValueError("The private inventory path is unavailable.")
    if read_only:
        return sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True, timeout=5)
    return sqlite3.connect(path, timeout=5)


def initialize(db):
    inventory_sweep.initialize(db)
    db.execute(
        "CREATE TABLE IF NOT EXISTS scan (kind TEXT PRIMARY KEY, pin TEXT NOT NULL, cursor INTEGER NOT NULL,"
        " sweep INTEGER NOT NULL)"
    )
    db.execute(
        "CREATE TABLE IF NOT EXISTS inventory (identity TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL,"
        " ongoing INTEGER NOT NULL, backfill INTEGER NOT NULL, sweep INTEGER NOT NULL, observed INTEGER NOT NULL,"
        " label TEXT NOT NULL DEFAULT '')"
    )
    if not any(row[1] == "label" for row in db.execute("PRAGMA table_info(inventory)")):
        db.execute("ALTER TABLE inventory ADD COLUMN label TEXT NOT NULL DEFAULT ''")
    if not any(row[1] == "first_seen" for row in db.execute("PRAGMA table_info(inventory)")):
        db.execute("ALTER TABLE inventory ADD COLUMN first_seen INTEGER NOT NULL DEFAULT 0")
    db.execute("CREATE INDEX IF NOT EXISTS inventory_kind ON inventory(kind, sweep)")
    db.execute(
        "CREATE INDEX IF NOT EXISTS inventory_new ON inventory(ongoing DESC,first_seen DESC,identity) WHERE state='missing'"
    )
    db.execute("CREATE INDEX IF NOT EXISTS inventory_old ON inventory(first_seen,identity) WHERE state='missing'")


def read_cursor(db, kind, pin):
    row = db.execute("SELECT pin, cursor, sweep FROM scan WHERE kind = ?", (kind,)).fetchone()
    if row is None:
        return 0, 0
    if row[0] != pin:
        raise ValueError("The Arr binding changed; review the old inventory before initializing a new one.")
    return row[1], row[2]


def inventory_change(path, suffix, previous, verified):
    """Plan changes only for the edited pair. A detached scan needs explicit approval."""
    kind = next(kind for kind, name in ROLE_SUFFIX.items() if name == suffix)
    roles = (f"primary_{suffix}", f"ad_{suffix}")
    if not path.is_file() or not all(role in verified for role in roles):
        return {"rebinds": []}
    with closing(open_inventory(path, read_only=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='scan'").fetchone():
            return {"rebinds": []}
        scan = db.execute("SELECT pin FROM scan WHERE kind=?", (kind,)).fetchone()
    if not scan:
        return {"rebinds": []}
    target = binding_pin(verified, roles)
    if scan[0] == target:
        return {"rebinds": []}
    change = (target, kind, scan[0])
    if (
        all(
            role in previous and previous[role][0] == verified[role][0] and previous[role][2:5] == verified[role][2:5]
            for role in roles
        )
        and binding_pin(previous, roles) == scan[0]
    ):
        return {"rebinds": [change]}
    return {"rebinds": [], "fresh": change}


def apply_inventory_rebinds(path, updates, fresh=None):
    """Replay safely: only an old, matching pin can be advanced."""
    if not path.is_file() or not (updates or fresh):
        return
    with closing(open_inventory(path)) as db, db:
        initialize(db)
        for update in updates:
            if db.execute("UPDATE scan SET pin=? WHERE kind=? AND pin=?", update).rowcount:
                inventory_sweep.reset(db, update[1])
        if fresh:
            changed = db.execute("UPDATE scan SET pin=?, cursor=0, sweep=0 WHERE kind=? AND pin=?", fresh)
            if changed.rowcount:
                db.execute("DELETE FROM inventory WHERE kind=?", (fresh[1],))
                inventory_sweep.reset(db, fresh[1])
            else:
                # A replay after a successful commit must not discard a newly started scan.
                read_cursor(db, fresh[1], fresh[0])


def save_batch(db, kind, pin, cursor, sweep, rows, next_cursor, done, ongoing, backfill, *, progress=None):
    with db:
        db.execute("BEGIN IMMEDIATE")
        if read_cursor(db, kind, pin) != (cursor, sweep):
            return False
        now = int(time.time())
        db.executemany(
            "INSERT INTO inventory (identity, kind, state, ongoing, backfill, sweep, observed, label, first_seen)"
            " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(identity) DO UPDATE SET"
            " first_seen=CASE WHEN inventory.state='ineligible' THEN excluded.first_seen ELSE inventory.first_seen END,"
            " state=excluded.state, label=excluded.label, ongoing=(inventory.ongoing OR"
            " (excluded.ongoing AND inventory.state='ineligible')), backfill=(inventory.backfill OR excluded.backfill),"
            " sweep=excluded.sweep, observed=excluded.observed",
            [
                (identity, kind, state, int(ongoing and sweep > 0), int(backfill), sweep, now, label, now)
                for identity, state, label in rows
            ],
        )
        if progress:
            progress.publish(db, kind, now)
        if done:
            db.execute("DELETE FROM inventory WHERE kind = ? AND sweep < ?", (kind, sweep))
        db.execute("INSERT OR REPLACE INTO scan VALUES (?, ?, ?, ?)", (kind, pin, next_cursor, sweep + int(done)))
        return True


def read_catalog(bindings, kind, pin, cache):
    # Only passive inventory can reuse a short root verification lease. Sync,
    # searches and import collection always verify their own live bindings.
    now = time.monotonic()
    if cache is not None and kind in cache:
        previous, verified, catalog = cache[kind]
        if pin == previous and 0 <= now - verified < 60:
            return catalog
    catalog = Catalog(bindings, kind)
    if cache is not None:
        cache[kind] = (pin, now, catalog)
    return catalog


def run_inventory(*, ongoing, backfill, path=STATE, manifest=MANIFEST, continuing=False, authorized=None, cache=None):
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
            if not inventory_sweep.due(db, kind, pin, continuing):
                continue
            try:
                cursor, sweep = read_cursor(db, kind, pin)
                catalog = read_catalog(bindings, kind, pin, cache if continuing else None)
                view = inventory_sweep.read_slice(db, catalog, pin, cursor)
                if authorized and not authorized():
                    return counts
                current = read_manifest_bindings(load_manifest(manifest))
                if not all(role in current for role in roles) or binding_pin(current, roles) != pin:
                    continue
                done = view.state == "complete"
                if done and cursor:
                    Catalog(current, kind)  # Verify live roots again before retiring absent rows.
                if cache is not None and view.state != "scanning":
                    cache.pop(kind, None)
                if save_batch(
                    db,
                    kind,
                    pin,
                    view.cursor,
                    sweep,
                    view.rows,
                    view.next_cursor,
                    done,
                    ongoing,
                    backfill,
                    progress=view,
                ):
                    counts[f"inventory_{kind}_observed"] = len(view.rows)
                    counts[f"inventory_{kind}_held"] = len(view.held)
                    counts[f"inventory_{kind}_pass_complete"] = int(done)
            except (OSError, RuntimeError, ValueError) as error:
                if cache is not None:
                    cache.pop(kind, None)
                inventory_sweep.delayed(db, kind, pin, error)
                counts[f"inventory_{kind}_deferred"] = 1
                counts[f"inventory_{kind}_pass_complete"] = 0
    return counts


def report(path, after, limit, mode):
    column = {"ongoing": "ongoing", "backfill": "backfill"}[mode]
    if not 1 <= limit <= 100:
        raise ValueError("Report page size must be between 1 and 100.")
    with closing(open_inventory(path, read_only=True)) as db:
        rows = db.execute(
            f"SELECT identity, state, observed FROM inventory WHERE {column}=1 AND identity > ?"
            " AND state NOT IN ('imported', 'ineligible') ORDER BY identity LIMIT ?",
            (after, limit),
        )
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
