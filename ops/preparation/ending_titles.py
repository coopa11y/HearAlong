"""Publish the current verified set independently of the bounded retry checkpoint."""

import hashlib
import os
import re
import sqlite3
import stat
import unicodedata
from contextlib import closing
from pathlib import Path, PurePosixPath
from tempfile import NamedTemporaryFile

from path_safety import open_parent


def title_row(source: str):
    filename = PurePosixPath(source).stem
    term = re.sub(r"[\W_]+", " ", unicodedata.normalize("NFKD", filename).lower()).strip()
    return hashlib.sha256(source.encode()).hexdigest(), source, term


def current_stamp(target: Path) -> str | None:
    try:
        info = target.lstat()
    except FileNotFoundError:
        return None
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("The ending title index must be a regular file.")
    return f"{info.st_ino}:{info.st_size}:{info.st_mtime_ns}"


def publish_titles(checkpoint: Path, sources: set[str], previous: object) -> dict:
    target = checkpoint.with_name("ending-titles.sqlite")
    ordered = sorted(sources)
    digest = hashlib.sha256(b"ending-titles-v1")
    for source in ordered:
        digest.update(source.encode() + b"\0")
    revision = digest.hexdigest()
    with open_parent(target, create=True) as directory:
        stamp = current_stamp(target)
        if stamp and previous == {"revision": revision, "stamp": stamp}:
            return previous
        # The existing read-only snapshot stays usable until the replacement is complete.
        with NamedTemporaryFile(dir=target.parent, prefix=".ending-titles-", delete=False) as handle:
            temporary = Path(handle.name)
        try:
            with closing(sqlite3.connect(temporary)) as db, db:
                db.execute("CREATE TABLE snapshot(revision TEXT NOT NULL)")
                db.execute("INSERT INTO snapshot VALUES (?)", (revision,))
                db.execute("CREATE TABLE titles(id TEXT PRIMARY KEY, source TEXT NOT NULL, term TEXT NOT NULL)")
                db.executemany("INSERT INTO titles VALUES (?,?,?)", map(title_row, ordered))
                db.execute("CREATE INDEX title_order ON titles(term, id)")
            if os.name == "posix" and 1000 in os.getgroups():
                os.chown(temporary, -1, 1000)
            temporary.chmod(0o640)
            stamp = current_stamp(temporary)
            temporary.replace(target)
            if directory is not None:
                os.fsync(directory)
        finally:
            temporary.unlink(missing_ok=True)
    return {"revision": revision, "stamp": stamp}
