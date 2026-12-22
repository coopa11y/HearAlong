"""Read explicit Arr import handoffs without joining the Arr network."""

import sqlite3
from collections import defaultdict
from contextlib import closing
from pathlib import PurePosixPath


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
                """SELECT rowid, kind, primary_rel, companion_rel FROM imported
                                 WHERE rowid>? AND rowid<=? ORDER BY rowid LIMIT 256""",
                (after, last),
            ).fetchall()
            if not rows:
                break
            after = rows[-1][0]
            yield from rows


def imported_pairs(state_path, mappings, media_extensions):
    if not state_path or not state_path.is_file() or state_path.is_symlink():
        return []
    roots = defaultdict(list)
    for _, primary, _, _, companion, _, kind in mappings:
        roots[kind].append((primary, companion))
    try:
        return mapped_pairs(handoffs(state_path), roots, media_extensions)
    except OSError, sqlite3.Error:
        return []  # No handoff yet, or the controller is completing a transaction.


def mapped_pairs(rows, roots, media_extensions):
    result = []
    for _, kind, primary_name, companion_name in rows:
        pairs = roots.get({"movie": "movie", "episode": "series"}.get(kind), [])
        if len(pairs) != 1:
            continue
        left = mounted_file(pairs[0][0], primary_name, media_extensions)
        right = mounted_file(pairs[0][1], companion_name, media_extensions)
        if left and right:
            try:
                if not left.samefile(right):
                    result.append((left, right))
            except OSError:
                continue
    return result
