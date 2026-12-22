"""Stream missing inventory into bounded per-provider shortlists."""

import json
from contextlib import closing
from dataclasses import dataclass, field
from itertools import batched

import arr_inventory
from schedule_policy import DAY


@dataclass
class Candidate:
    identity: str
    label: str
    kind: str
    since: int
    command: int | None = None


@dataclass
class Selection:
    eligible: int = 0
    cooldown: int = 0
    choices: dict = field(default_factory=lambda: {"movie": [], "episode": []})

    def ordered(self, progress, policy):
        # Interleave provider slots so a long series can never monopolize a run.
        items = []
        for kind, rows in self.choices.items():
            offset = getattr(progress, kind) if progress.running else 0
            for index, row in enumerate(rows[: policy.allowance(kind) - offset]):
                items.append((offset + index, row))
        return [item for _, item in sorted(items, key=lambda entry: entry[0])]


def matching_inventory(db, policy):
    for kind, pin in policy.pins.items():
        source = "series" if kind == "episode" else kind
        if not db.execute("SELECT 1 FROM scan WHERE kind=? AND pin=?", (source, pin)).fetchone():
            return False
    return True


def with_history(requests, cursor, now):
    # Join only the current inventory batch against the durable, indexed history.
    # The inventory and controller are separate databases with different permissions.
    for batch in batched(cursor, 256):
        keys = json.dumps([identity for identity, _ in batch])
        prior = {
            row[0]: row[1:]
            for row in requests.execute(
                """SELECT r.identity,r.phase,a.pin,a.sent,a.attempts,a.command,a.missed
                   FROM search_requests r LEFT JOIN schedule_attempts a ON a.identity=r.identity
                   WHERE r.identity IN (SELECT value FROM json_each(?))""",
                (keys,),
            )
        }
        deferred = {
            row[0]
            for row in requests.execute(
                "SELECT identity FROM schedule_deferred WHERE identity IN (SELECT value FROM json_each(?)) AND until_at>?",
                (keys, now),
            )
        }
        for identity, label in batch:
            if identity not in deferred:
                yield identity, label, prior.get(identity)


def select_candidates(requests, policy, now, *, only=None):
    ongoing, backfill = arr_inventory.inventory_options()
    backfill = backfill and policy.options["backfill"]
    if not (ongoing or backfill) or not arr_inventory.STATE.is_file():
        return None
    result = Selection()
    with closing(arr_inventory.open_inventory(arr_inventory.STATE, read_only=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("BEGIN")
        if not matching_inventory(db, policy):
            return None
        order = "ongoing DESC, first_seen DESC, identity" if policy.options["prioritizeNew"] else "first_seen, identity"
        query = """SELECT identity,label FROM inventory WHERE state='missing'
                   AND ((? AND ongoing=1) OR (? AND backfill=1))"""
        query += " AND identity=?" if only else " ORDER BY " + order
        args = (ongoing, backfill, only) if only else (ongoing, backfill)
        for identity, label, previous in with_history(requests, db.execute(query, args), now):
            kind = "movie" if identity.startswith("tmdb:") else "episode"
            if kind not in policy.pins:
                continue
            since, command = now - DAY, None
            if previous:
                phase, pin, since, attempts, command, missed = previous
                if (
                    phase != "no-match"
                    or not missed
                    or not command
                    or pin != policy.pins[kind]
                    or attempts >= policy.options["maxAttempts"]
                ):
                    continue
                if now - since < DAY * policy.options["retryDays"]:
                    result.cooldown += 1
                    continue
            result.eligible += 1
            if len(result.choices[kind]) < policy.allowance(kind):
                result.choices[kind].append(Candidate(identity, label[:240] or identity, kind, since, command))
    return result
