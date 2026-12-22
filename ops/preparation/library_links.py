"""Preview or reconcile links under a separately mounted, dedicated overlay."""

import json
import os
import sqlite3
import stat
from argparse import ArgumentParser
from contextlib import closing
from pathlib import Path
from uuid import uuid4

from arr_topology import load_manifest, overlaps, read_manifest_bindings
from library_link_plan import plan_library_links
from path_safety import open_parent
from prepare import MAPPINGS

STATE = Path("/state/library-links.sqlite")
PREVIEW_ROOT = Path("/overlay")
WRITE_ROOT = Path("/managed-overlay")


def current_link(folder, name):
    try:
        info = os.stat(name, dir_fd=folder, follow_symlinks=False)
        if not stat.S_ISLNK(info.st_mode):
            return False
        return os.readlink(name, dir_fd=folder)
    except FileNotFoundError:
        return None


def replace_owned(folder, name, expected, target):
    temporary = f".hearalong-link-{uuid4().hex}"
    os.symlink(target, temporary, dir_fd=folder)
    try:
        if current_link(folder, name) != expected:
            return False
        os.replace(temporary, name, src_dir_fd=folder, dst_dir_fd=folder)
        return True
    finally:
        try:
            os.unlink(temporary, dir_fd=folder)
        except FileNotFoundError:
            pass


def reconcile_link(destination, target, owned, *, apply):
    target = str(target)
    try:
        with open_parent(destination, create=apply, directory_mode=0o755) as folder:
            name = destination.name if folder is not None else str(destination)
            present = current_link(folder, name)
            if present == target:
                return "matching"
            if present is None:
                if apply:
                    try:
                        os.symlink(target, name, dir_fd=folder)
                    except FileExistsError:
                        return "conflict"
                return "new"
            if not isinstance(present, str) or present != owned:
                return "conflict"
            return "updated" if not apply or replace_owned(folder, name, present, target) else "conflict"
    except FileNotFoundError:
        if not apply:
            return "new"
        raise


def reconcile_plan(db, root, desired, *, apply):
    counts = {"matching": 0, "new": 0, "updated": 0, "conflict": 0}
    updates = []
    for relative, target in desired.items():
        if relative.is_absolute() or not relative.parts or ".." in relative.parts:
            raise ValueError("Invalid overlay destination.")
        key = relative.as_posix()
        owned = db.execute("SELECT target FROM managed WHERE destination = ?", (key,)).fetchone()
        action = reconcile_link(root / relative, target, owned[0] if owned else None, apply=apply)
        counts[action] += 1
        if apply and action != "conflict":
            updates.append((key, str(target)))
    if updates:
        with db:
            db.executemany("INSERT OR REPLACE INTO managed VALUES (?, ?)", updates)
    return counts


def run_library_links(*, apply=False):
    if apply and (
        os.environ.get("HEARALONG_CONTROLLER_ONLY") != "1" or os.environ.get("HEARALONG_MANAGE_LIBRARY_LINKS") != "1"
    ):
        raise ValueError("Library link writes are not enabled in this deployment.")
    root = WRITE_ROOT if apply else PREVIEW_ROOT
    if not root.is_dir() or root.resolve(strict=True) != root or (apply and not os.path.ismount(root)):
        raise ValueError("The dedicated library link mount is unavailable.")
    bindings = read_manifest_bindings(load_manifest("/secrets/bindings.json"))
    if apply and (not root.samefile(PREVIEW_ROOT) or any(overlaps(root, binding[3]) for binding in bindings.values())):
        raise ValueError(
            "The writable link mount must match the read-only overlay and stay separate from source media."
        )
    desired = {}
    for mapping in MAPPINGS:
        suffix = "radarr" if mapping.media_type == "movie" else "sonarr"
        if f"primary_{suffix}" not in bindings:
            continue
        base = mapping.overlay_root.relative_to(PREVIEW_ROOT)
        for relative, target in plan_library_links(bindings, mapping).items():
            key = base / relative
            if key in desired:
                raise ValueError("Library link plans overlap.")
            desired[key] = target
    if STATE.is_symlink():
        raise ValueError("The library link state path is linked.")
    with closing(sqlite3.connect(STATE if apply else ":memory:", timeout=5)) as db:
        db.execute("CREATE TABLE IF NOT EXISTS managed (destination TEXT PRIMARY KEY, target TEXT NOT NULL)")
        return reconcile_plan(db, root, desired, apply=apply)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    print(json.dumps(run_library_links(apply=args.apply)))
