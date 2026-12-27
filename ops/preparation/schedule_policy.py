"""Validate the shared admin policy independently at the write boundary."""

import json
import re
from dataclasses import dataclass

DAY = 86400
LIMITS = {
    "intervalHours": 168,
    "moviesPerRun": 50,
    "episodesPerRun": 50,
    "dailyLimit": 500,
    "maxDownloads": 20,
    "retryDays": 90,
    "maxAttempts": 10,
    "minFreeGB": 100000,
    "startHour": 23,
    "endHour": 23,
}
FLAGS = {"enabled", "radarr", "sonarr", "prioritizeNew", "backfill"}
PROVIDERS = {"movie": "radarr", "episode": "sonarr"}
BATCH = {"movie": "moviesPerRun", "episode": "episodesPerRun"}


@dataclass(frozen=True)
class Policy:
    revision: str
    options: dict
    pins: dict
    paused: bool
    requested: int

    def window(self, at):
        """First allowed UTC instant at or after at. Equal endpoints mean all day."""
        start, end = self.options["startHour"], self.options["endHour"]
        hour = at % DAY // 3600
        if start == end or (hour - start) % 24 < (end - start) % 24:
            return at
        return at // DAY * DAY + start * 3600 + (DAY if hour >= start else 0)

    def allowance(self, kind):
        return self.options[BATCH[kind]] if kind in self.pins else 0

    def approved(self, pins):
        return all(pins.get(k) == pin for k, pin in self.pins.items())


def load_policy(db):
    row = db.execute("SELECT revision,options,pins,paused,requested FROM search_schedule WHERE id=1").fetchone()
    if not row:
        return None
    revision, raw, bindings, paused, requested = row
    if (
        not isinstance(revision, str)
        or not revision
        or not isinstance(raw, str)
        or len(raw) > 2048
        or not isinstance(bindings, str)
        or len(bindings) > 512
        or paused not in (0, 1)
        or type(requested) is not int
        or requested < 0
    ):
        raise ValueError("Invalid search schedule.")
    options, pins = json.loads(raw), json.loads(bindings)
    if (
        not isinstance(options, dict)
        or set(options) != FLAGS | LIMITS.keys()
        or any(type(options[key]) is not bool for key in FLAGS)
    ):
        raise ValueError("Invalid schedule flags.")
    for key, maximum in LIMITS.items():
        minimum = 0 if key in ("startHour", "endHour") else 1
        if type(options[key]) is not int or not minimum <= options[key] <= maximum:
            raise ValueError("Invalid schedule limits.")
    roles = {kind for kind, name in PROVIDERS.items() if options[name]} if options["enabled"] else set()
    if (
        not isinstance(pins, dict)
        or set(pins) != roles
        or (options["enabled"] and not roles)
        or any(not isinstance(pin, str) or not re.fullmatch("[a-f0-9]{64}", pin) for pin in pins.values())
    ):
        raise ValueError("Invalid schedule bindings.")
    return Policy(revision, options, pins, bool(paused), requested)
