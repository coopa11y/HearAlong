"""Opt-in default and per-title fallback for a trusted linear timing map."""

import json
import math
from pathlib import Path

DEFAULT_KEY = "$default"


def ending_rule(path: Path, source: str) -> float | dict | str | None:
    try:
        rules = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    match rules:
        case dict():
            value = rules.get(source, rules.get(DEFAULT_KEY))
        case _:
            raise ValueError("Ending policy must be a settings object.")
    if value is None or value == "strict":
        return value
    if isinstance(value, dict):
        seconds = value.get("seconds")
        if type(seconds) not in (int, float) or not math.isfinite(seconds) or not 0 < seconds <= 43200:
            raise ValueError("An ending timestamp must be between zero and twelve hours.")
        return {"seconds": float(seconds)}
    if type(value) not in (int, float) or not math.isfinite(value) or not 90 <= value < 100:
        raise ValueError("An ending policy must be a percentage from 90 up to (but not including) 100.")
    return float(value)


def receipt_rule(receipt: dict):
    if receipt.get("endingRuleStrict") is True:
        return "strict"
    seconds = receipt.get("endingAfterSeconds")
    return {"seconds": seconds} if seconds is not None else receipt.get("endingAfterPercent")


def rule_fields(rule):
    if rule is None:
        return {}
    if rule == "strict":
        return {"endingRuleStrict": True}
    return {"endingAfterSeconds": rule["seconds"]} if isinstance(rule, dict) else {"endingAfterPercent": rule}


def ending_cutoff(report: dict, gaps: list[tuple[float, float]], video, companion, rule):
    """Return the actual unsupported ending in primary-media seconds, not the threshold."""
    if rule is None or rule == "strict" or video is None or companion is None or abs(video - companion) > 2:
        return None
    if len(gaps) != 1 or report.get("mode") not in {"offset", "drift"}:
        return None
    start, end = gaps[0]
    if not 0 <= start < end or abs(companion - end) > 2:
        return None
    segments = report.get("segments", [])
    if len(segments) != 1:
        return None
    segment = segments[0]
    stretch = float(segment["stretch"])
    cutoff = float(segment["dst_start"]) + (start - float(segment["src_start"])) * stretch
    earliest = rule["seconds"] if isinstance(rule, dict) else video * rule / 100
    if not math.isfinite(cutoff) or not 0.97 <= stretch <= 1.03 or not earliest <= cutoff < video:
        return None
    return cutoff
