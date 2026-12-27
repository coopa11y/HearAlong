"""Read explicit Arr import handoffs without joining the Arr network."""

import re
import sqlite3
from collections import defaultdict
from contextlib import closing
from hashlib import sha256
from pathlib import PurePosixPath

MARKER = re.compile(r"hearalong-identity-[0-9a-f]{32}")
ACTIVE_IMPORTS = """SELECT i.rowid,i.kind,i.primary_rel,i.companion_rel,i.primary_root,i.companion_root
                    FROM imported i JOIN import_bindings b ON i.kind=b.kind AND i.scope=b.scope
                    WHERE length(i.scope)=67 AND substr(i.scope,1,3)='v1:'
                    AND substr(i.scope,4) NOT GLOB '*[^0-9a-f]*'"""


def mount_identity(root, marker):
    """Use the shared storage marker and physical directory, not a container-specific path."""
    if not MARKER.fullmatch(marker) or not (root / marker).is_dir() or (root / marker).is_symlink():
        raise ValueError("Invalid Arr storage marker.")
    info = root.stat()
    proof = sha256(f"{info.st_dev}:{info.st_ino}".encode()).hexdigest()
    return f"{marker}:{proof}"


def matches_mount(root, expected):
    if not isinstance(expected, str):
        return False
    try:
        return expected == mount_identity(root, expected.partition(":")[0])
    except OSError, ValueError:
        return False


def mounted_file(root, name, media_extensions):
    if not isinstance(name, str) or len(name) > 4096 or "\\" in name:
        return None
    relative = PurePosixPath(name)
    if (
        relative.is_absolute()
        or ".." in relative.parts
        or relative.as_posix() != name
        or relative.suffix.lower() not in media_extensions
    ):
        return None
    candidate = root / relative
    try:
        if candidate.is_file() and candidate.absolute() == candidate.resolve(strict=True):
            return candidate
    except OSError, ValueError:
        pass
    return None


def handoffs(state_path):
    # Release the SQLite read lock between batches, before doing filesystem I/O.
    # A new or replaced handoff beyond the high-water mark waits for the next pass.
    with closing(sqlite3.connect(state_path.resolve().as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA trusted_schema = OFF")
        last = db.execute("SELECT max(rowid) FROM imported").fetchone()[0]
        after = 0
        while last and after < last:
            rows = db.execute(
                ACTIVE_IMPORTS + " AND i.rowid>? AND i.rowid<=? ORDER BY i.rowid LIMIT 256",
                (after, last),
            ).fetchall()
            if not rows:
                break
            after = rows[-1][0]
            yield from rows


def imported_pairs(state_path, mappings, media_extensions):
    if not state_path or not state_path.is_file() or state_path.is_symlink():
        return []
    roots = mapped_roots(mappings)
    try:
        return [pair for _, *row in handoffs(state_path) if (pair := resolve_pair(row, roots, media_extensions))]
    except OSError, sqlite3.Error:
        return []  # No bound handoff yet, or the controller is completing a transaction.


def mapped_roots(mappings):
    roots = defaultdict(list)
    for _, primary, _, _, companion, _, kind in mappings:
        roots[kind].append((primary, companion))
    return roots


def resolve_pair(row, roots, media_extensions):
    kind, primary_name, companion_name, primary_id, companion_id = row
    pairs = roots.get({"movie": "movie", "episode": "series"}.get(kind), [])
    if len(pairs) != 1:
        return None
    primary, companion = pairs[0]
    if not matches_mount(primary, primary_id) or not matches_mount(companion, companion_id):
        return None
    left = mounted_file(primary, primary_name, media_extensions)
    right = mounted_file(companion, companion_name, media_extensions)
    try:
        if left and right and not left.samefile(right):
            return left, right
    except OSError:
        pass
    return None
