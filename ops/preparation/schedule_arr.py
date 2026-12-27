"""Companion-only, read-only Arr evidence for scheduled searches."""

from datetime import datetime

import prepare
from arr_preview import parse_target
from companion_search import (
    SEARCH_CONTRACTS,
    TitleUnavailable,
    fetch_title,
    imported_relative,
    positive_id,
    remote_call,
    target_roles,
)
from ready_index import read_bounded_receipt, verified_ready_audio


class TitleReview(ValueError):
    """Prepared audio evidence for just this title needs attention."""


def _first_page(role, binding, route, **filters):
    """Ask v3 for a count and one row, never the entire download or history list."""
    page = remote_call(role, binding, route, query={"page": 1, "pageSize": 1, **filters})
    if not isinstance(page, dict) or any(type(page.get(k)) is not int or page[k] != 1 for k in ("page", "pageSize")):
        raise ValueError("Arr returned an invalid queue or history page.")
    count, rows = page.get("totalRecords"), page.get("records")
    if (
        type(count) is not int
        or count < 0
        or not isinstance(rows, list)
        or len(rows) != min(count, 1)
        or (rows and not isinstance(rows[0], dict))
    ):
        raise ValueError("Arr returned an incomplete queue or history count.")
    if count > 1 and route == "history" and (page.get("sortKey"), page.get("sortDirection")) != ("date", "descending"):
        raise ValueError("Arr did not confirm newest-first history.")
    return count, rows


def active_downloads(bindings) -> int:
    total = 0
    for role, flag in (("ad_radarr", "includeUnknownMovieItems"), ("ad_sonarr", "includeUnknownSeriesItems")):
        if role not in bindings:
            if role.replace("ad_", "primary_") in bindings:
                raise ValueError("The companion connection is incomplete.")
            continue
        count, _ = _first_page(role, bindings[role], "queue", **{flag: "true"})
        total += count
    return total


def _queued(role, binding, title, record):
    # A pending Sonarr season pack may have a series ID but no v3 episode ID.
    # Filter at series level and do not treat an unidentified pack as safe.
    movie = role == "ad_radarr"
    field = "movieId" if movie else "seriesId"
    title_id = positive_id(title, error=TitleUnavailable)
    rows = remote_call(role, binding, "queue/details", query={field: title_id})
    if not isinstance(rows, list) or len(rows) > 10000:
        raise ValueError("Arr did not return a complete target queue.")
    for row in rows:
        if not isinstance(row, dict) or positive_id(row, field) != title_id:
            raise ValueError("Arr did not confirm the target queue.")
        if movie or row.get("episodeId") is None or positive_id(row, "episodeId") == record:
            return True
    return False


def _recent_grab(role, binding, record, since):
    # Event type 1 is Grabbed on both providers. Radarr takes movieIds (plural).
    movie = role == "ad_radarr"
    selector = {"movieIds" if movie else "episodeId": record}
    _, rows = _first_page(role, binding, "history", eventType=1, sortKey="date", sortDirection="descending", **selector)
    if not rows:
        return False
    row = rows[0]
    if (
        positive_id(row, "movieId" if movie else "episodeId") != record
        or row.get("eventType") != "grabbed"
        or not isinstance(row.get("date"), str)
    ):
        raise ValueError("Arr did not confirm the requested grab history.")
    grabbed = datetime.fromisoformat(row["date"])
    if grabbed.tzinfo is None:
        raise ValueError("Arr returned a grab date without a time zone.")
    return grabbed.timestamp() >= since


def _already_prepared(bindings, target):
    primary, companion = target_roles(target.kind)
    binding = bindings[primary]
    kind = "movie" if target.kind == "movie" else "series"
    roots = [(m.primary_root, m.companion_root) for m in prepare.MAPPINGS if m.media_type == kind]
    if roots != [(binding[3], bindings[companion][3])]:
        raise ValueError("Scheduled searches require one matching preparation mapping for this pair.")
    if not prepare.OUTPUT_ROOT.is_dir() or prepare.OUTPUT_ROOT.is_symlink():
        raise ValueError("The prepared audio mount is unavailable.")
    title, record = fetch_title(primary, binding, target.kind, target.external_id, target.season, target.episode)
    video = binding[3] / imported_relative(primary, binding, title, record, target.kind)
    if video.suffix.lower() not in prepare.MEDIA_EXTENSIONS:
        raise TitleReview("The primary file cannot be prepared.")
    _, receipt_path, _, source = prepare.output_paths(video)
    if receipt_path.resolve() != receipt_path:
        raise TitleReview("The prepared audio receipt path is linked.")
    try:
        receipt_path.stat()
    except FileNotFoundError:
        return False
    receipt = read_bounded_receipt(receipt_path)
    if not receipt or receipt.get("sourcePath") != source:
        raise TitleReview("The prepared audio receipt cannot be verified.")
    if receipt.get("state") != "ready":
        raise TitleReview("The existing preparation requires review.")
    if not verified_ready_audio(receipt_path, receipt, source, video.stat(), 0):
        raise TitleReview("The existing prepared audio requires review.")
    return True


def _confirmed_miss(role, binding, record, command_id, since):
    command = remote_call(role, binding, f"command/{command_id}")
    name, field = SEARCH_CONTRACTS[role]
    if not isinstance(command, dict) or positive_id(command) != command_id or command.get("name") != name:
        raise ValueError("Arr did not return the acknowledged search command.")
    body = command.get("body")
    ids = body.get(field) if isinstance(body, dict) else None
    if ids != [record] or type(ids[0]) is not int or body.get("name", name) != name:
        raise ValueError("The Arr command did not target this single companion record.")
    if command.get("status") in ("queued", "started"):
        return False
    if (
        command.get("status") != "completed"
        or command.get("result") != "successful"
        or command.get("exception")
        or not isinstance(command.get("queued"), str)
    ):
        raise ValueError("Arr did not confirm a successful search.")
    queued = datetime.fromisoformat(command["queued"])
    if queued.tzinfo is None or queued.timestamp() < since:
        raise ValueError("The acknowledged command predates this search attempt.")
    # The live v3 handlers report the grab count in the completion message.
    # An expired command or a changed/absent message is not proof of a miss.
    message = command.get("message")
    return isinstance(message, str) and message.endswith(" 0 reports downloaded.")


def eligible(bindings, identity: str, since: int, command_id: int | None) -> bool:
    if type(since) is not int or since < 0:
        raise ValueError("Invalid search history boundary.")
    if command_id is not None and (type(command_id) is not int or not 0 < command_id <= 2147483647):
        raise ValueError("Invalid acknowledged search command.")
    target = parse_target(identity)
    primary, role = target_roles(target.kind)
    if not bindings.get(primary) or not bindings.get(role):
        raise ValueError("Missing primary or companion binding.")
    binding = bindings[role]
    title, item = fetch_title(role, binding, target.kind, target.external_id, target.season, target.episode)
    record = positive_id(item, error=TitleUnavailable)
    if command_id is not None and not _confirmed_miss(role, binding, record, command_id, since):
        return False
    if target.kind == "movie":
        if item.get("hasFile") is not False or item.get("movieFile"):
            return False
    elif type(item.get("episodeFileId")) is not int or item["episodeFileId"] != 0:
        return False
    return not (
        _queued(role, binding, title, record)
        or _recent_grab(role, binding, record, since)
        or _already_prepared(bindings, target)
    )
