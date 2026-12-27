"""Controller-owned execution cursors in the existing durable search queue."""

import json
from dataclasses import dataclass

from schedule_policy import DAY, load_policy
from ui_search_requests import dispatch_due, meta


@dataclass
class Progress:
    revision: str = ""
    started: int = 0
    running: bool = False
    movie: int = 0
    episode: int = 0
    skipped: int = 0

    def save(self, db):
        db.execute(
            "INSERT OR REPLACE INTO schedule_progress VALUES (1,?,?,?,?,?,?)",
            (self.revision, self.started, int(self.running), self.movie, self.episode, self.skipped),
        )

    def next_run(self, policy, now):
        if policy.paused or not policy.options["enabled"]:
            return None
        if not self.started or self.running or policy.requested:
            return policy.window(now)
        return policy.window(max(now, self.started + policy.options["intervalHours"] * 3600))


def progress(db, policy, now):
    row = db.execute(
        "SELECT revision,started,running,movie,episode,skipped FROM schedule_progress WHERE id=1"
    ).fetchone()
    result = Progress(*row) if row else Progress()
    if not result.started:
        return result
    if result.revision != policy.revision or now >= result.started + policy.options["intervalHours"] * 3600:
        result.running = False
    return result


def usage(db, now):
    # Never renew the budget on a clock rollback, pause or policy edit.
    return 0 if meta(db, "scheduleDay", -1) < now // DAY else meta(db, "scheduleUsed")


def workload(db):
    counts = dict(
        db.execute(
            "SELECT phase,count(*) FROM search_requests WHERE phase IN ('waiting-import','delivery-unknown','preparing') GROUP BY phase"
        )
    )
    return counts.get("waiting-import", 0) + counts.get("delivery-unknown", 0), counts.get("preparing", 0)


def capacity(db, policy, now, downloads):
    if usage(db, now) >= policy.options["dailyLimit"]:
        return "daily"
    pending, preparing = workload(db)
    if preparing >= 4:
        return "backlog"
    # An acknowledged search can start downloading after this queue snapshot.
    # Reserve its slot even if the same item may already be in Arr's count.
    if pending >= 4 or pending + downloads >= policy.options["maxDownloads"]:
        return "capacity"
    if (
        not dispatch_due(db, now)
        or db.execute("SELECT 1 FROM search_requests WHERE phase IN ('queued','dispatching') LIMIT 1").fetchone()
    ):
        return "busy"
    return None


def start(db, policy, now):
    run = Progress(policy.revision, now, True)
    run.save(db)
    db.execute("DELETE FROM schedule_report WHERE id=1")
    db.execute("UPDATE search_schedule SET requested=0 WHERE id=1 AND revision=?", (policy.revision,))
    return run


def due(db, policy, now):
    current = db.execute("SELECT report FROM schedule_report WHERE id=1 AND revision=?", (policy.revision,)).fetchone()
    if current:
        last = json.loads(current[0])["checkedAt"]
        if 0 <= now - last < 60:
            return False
    return True


def publish(db, policy, now, reason, selection=None, downloads=None):
    with db:
        db.execute("BEGIN IMMEDIATE")
        current = load_policy(db)
        if not current or current.revision != policy.revision:
            return
        run = progress(db, current, now)
        upcoming = run.next_run(current, now)
        if upcoming and usage(db, now) >= current.options["dailyLimit"]:
            upcoming = current.window(max(upcoming, (now // DAY + 1) * DAY))
        choices = selection.ordered(run, current) if selection else []
        remaining = max(0, policy.options["dailyLimit"] - usage(db, now))
        report = {
            "checkedAt": now,
            "nextRun": upcoming,
            "eligible": selection.eligible if selection else 0,
            "cooldown": selection.cooldown if selection else 0,
            "used": usage(db, now),
            "downloads": downloads,
            "pendingImports": workload(db)[0],
            "lastRun": run.started or None,
            "submitted": run.movie + run.episode,
            "skipped": run.skipped,
            "running": bool(run.running),
            "reason": reason,
            "preview": [{"identity": item.identity, "label": item.label} for item in choices[: min(20, remaining)]],
        }
        db.execute(
            "INSERT OR REPLACE INTO schedule_report VALUES(1,?,?)",
            (policy.revision, json.dumps(report, ensure_ascii=False)),
        )
