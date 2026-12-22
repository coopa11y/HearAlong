"""Controller-private title ownership and bounded, resumable sync passes."""

import json
import sqlite3
from contextlib import closing, contextmanager
from hashlib import sha256

from arr_catalog import display_title, title_identity


@contextmanager
def journal(path):
    if path.is_symlink() or not path.parent.is_dir():
        raise ValueError("Invalid catalog sync state path.")
    db = sqlite3.connect(path, timeout=2)
    db.row_factory = sqlite3.Row
    try:
        db.executescript("""
            PRAGMA trusted_schema=OFF;
            PRAGMA locking_mode=EXCLUSIVE;
            PRAGMA synchronous=FULL;
            CREATE TABLE IF NOT EXISTS pairs (
              pin TEXT PRIMARY KEY, ongoing INTEGER, backfill INTEGER, cursor INTEGER DEFAULT 0,
              added INTEGER DEFAULT 0, updated INTEGER DEFAULT 0
            );
            CREATE TABLE IF NOT EXISTS titles (
              pin TEXT, external INTEGER, source INTEGER, cohort TEXT, remote INTEGER,
              expected INTEGER, state TEXT DEFAULT 'new', label TEXT, present INTEGER DEFAULT 1, profile INTEGER,
              PRIMARY KEY(pin, external)
            );
        """)
        columns = {row[1] for row in db.execute("PRAGMA table_info(titles)")}
        if "present" not in columns:
            db.execute("ALTER TABLE titles ADD COLUMN present INTEGER DEFAULT 1")
        if "profile" not in columns:
            db.execute("ALTER TABLE titles ADD COLUMN profile INTEGER")
        # Only the controller owns this file. Keep the lease through the
        # network calls, even across commits of individual write intents.
        db.execute("BEGIN EXCLUSIVE")
        db.commit()
        yield db
    finally:
        db.close()


def observe_companions(db, pin, left, right, known, snapshot):
    # Persist existing pairs before any write. Even a crash before the first
    # visit must not turn a manual removal into a new add next cycle.
    if not right:
        return
    db.executemany(
        "UPDATE titles SET remote=?,expected=? WHERE pin=? AND external=? AND state='new' AND remote IS NULL",
        (
            (
                title_identity(right[key], "id"),
                1 if row.get("monitored") is True and right[key].get("monitored") is True else None,
                pin,
                key,
            )
            for key, row in left.items()
            if key in right and (snapshot or key not in known)
        ),
    )


def select_titles(db, pin, options, left, right=None):
    """Take a complete baseline, even if writes must span many controller ticks."""
    with db:
        previous = db.execute("SELECT * FROM pairs WHERE pin=?", (pin,)).fetchone()
        if not options:
            if previous:
                db.execute("UPDATE pairs SET ongoing=0,backfill=0 WHERE pin=?", (pin,))
            return []
        ongoing, backfill = options["ongoing"], options["backfill"]
        starting = not previous or not previous["ongoing"]
        snapshot = backfill and (not previous or not previous["backfill"])
        if starting and ongoing:
            db.execute(
                "UPDATE titles SET cohort='baseline' WHERE pin=? AND cohort='ongoing' AND remote IS NULL "
                "AND state IN ('new','excluded','invalid')",
                (pin,),
            )
        db.execute(
            "INSERT INTO pairs(pin,ongoing,backfill) VALUES(?,?,?) ON CONFLICT(pin) DO UPDATE SET "
            "ongoing=excluded.ongoing,backfill=excluded.backfill",
            (pin, ongoing, backfill),
        )
        known = dict(db.execute("SELECT external,present FROM titles WHERE pin=?", (pin,)))
        # Retain reservations even if the primary disappears for a scan.
        db.executemany(
            "UPDATE titles SET present=? WHERE pin=? AND external=?",
            ((key in left, pin, key) for key, present in known.items() if present != (key in left)),
        )
        cohort = "ongoing" if ongoing and not starting else "baseline"
        db.executemany(
            "INSERT INTO titles(pin,external,source,cohort,label) VALUES(?,?,?,?,?)",
            ((pin, key, row["id"], cohort, display_title(row)) for key, row in left.items() if key not in known),
        )
        observe_companions(db, pin, left, right, known, (starting and ongoing) or snapshot)
        if snapshot:
            db.executemany(
                "UPDATE titles SET cohort='backfill' WHERE pin=? AND external=?", ((pin, key) for key in left)
            )
        # A completed backfill never authorizes *future* additions. Ongoing
        # monitoring can follow records already managed by either mode.
        rows = db.execute(
            "SELECT external,source,state,remote,expected,pin,profile FROM titles WHERE pin=? AND "
            "((? AND cohort='backfill') OR (? AND (cohort='ongoing' OR remote IS NOT NULL))) "
            "AND state != 'protected' ORDER BY external",
            (pin, backfill, ongoing),
        )
        active = [row for row in rows if row["external"] in left]
        cursor = previous["cursor"] if previous else 0
        return [row for row in active if row["external"] > cursor] + [
            row for row in active if row["external"] <= cursor
        ]


def remember(db, row, state, *, remote=None, expected=None, counter=None, profile=None):
    db.execute(
        "UPDATE titles SET remote=?,expected=?,state=?,profile=? WHERE pin=? AND external=?",
        (remote, expected, state, profile, row["pin"], row["external"]),
    )
    db.execute(
        "UPDATE pairs SET cursor=?,added=added+?,updated=updated+? WHERE pin=?",
        (row["external"], int(counter == "add"), int(counter == "update"), row["pin"]),
    )
    if counter or state in ("adding", "changing"):
        db.commit()  # Other, read-only observations commit together at the end of a batch.


def totals(db, pin, report_path=None):
    pair = db.execute("SELECT added, updated FROM pairs WHERE pin=?", (pin,)).fetchone()
    counts = dict(db.execute("SELECT state, COUNT(*) FROM titles WHERE pin=? AND present=1 GROUP BY state", (pin,)))
    rows = db.execute(
        "SELECT external,label,state,remote FROM titles WHERE pin=? AND present=1 AND "
        "state IN ('adding','changing','held','invalid') ORDER BY external",
        (pin,),
    )
    issues = [
        (key, label, "invalid" if state == "invalid" else "monitor" if remote else "add")
        for key, label, state, remote in rows
    ]
    extra = {}
    if report_path and (len(issues) > 10 or report_path.exists()):
        extra["issueRevision"] = publish_issues(report_path, issues if len(issues) > 10 else [])
    return {
        "added": pair["added"] if pair else 0,
        "updated": pair["updated"] if pair else 0,
        "issues": [{"externalId": key, "title": label, "reason": reason} for key, label, reason in issues[:10]],
        **extra,
        "skipped": counts.get("protected", 0) + counts.get("excluded", 0),
        "failed": len(issues),
    }


def publish_issues(path, issues):
    """Publish only review fields. The app never reads the exclusive write journal."""
    if path.is_symlink():
        raise ValueError("Invalid sync report path.")
    revision = sha256(json.dumps(issues, ensure_ascii=False).encode()).hexdigest()
    with closing(sqlite3.connect(path, timeout=2)) as report, report:
        report.execute("PRAGMA trusted_schema=OFF")
        report.execute("CREATE TABLE IF NOT EXISTS snapshot (revision TEXT PRIMARY KEY)")
        report.execute(
            "CREATE TABLE IF NOT EXISTS issues (position INTEGER PRIMARY KEY, external INTEGER, label TEXT, reason TEXT)"
        )
        if not report.execute("SELECT 1 FROM snapshot WHERE revision=?", (revision,)).fetchone():
            report.execute("DELETE FROM snapshot")
            report.execute("DELETE FROM issues")
            report.executemany("INSERT INTO issues VALUES (?,?,?,?)", ((i, *issue) for i, issue in enumerate(issues)))
            report.execute("INSERT INTO snapshot VALUES (?)", (revision,))
    return revision
