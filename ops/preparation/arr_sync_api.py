"""Narrow companion catalog operations on a verified Arr pair."""

import json
import os
import re
from hashlib import sha256
from urllib.request import Request

from arr_catalog import positive_id, row_index, title_identity
from arr_client import _arr_url, _json_response, check_arr_write
from arr_topology import approved_endpoint
from plugin_runtime import plugin_enabled

EXTERNAL_ID = {"movie": "tmdbId", "series": "tvdbId"}


def exclusions(catalog):
    """Do not interpret a failed or partial exclusion list as permission to add."""
    path = {"movie": "exclusions/paged", "series": "importlistexclusion/paged"}[catalog.kind]
    field = EXTERNAL_ID[catalog.kind]
    result, total = set(), None
    for page in range(1, 101):
        data = catalog.get(catalog.companion, path, {"page": page, "pageSize": 250})
        if (
            not isinstance(data, dict)
            or type(data.get("page")) is not int
            or data["page"] != page
            or type(data.get("totalRecords")) is not int
            or (total is not None and total != data["totalRecords"])
        ):
            raise ValueError("Arr exclusion list is incomplete or changed during sync.")
        total = data["totalRecords"]
        ids = row_index(data.get("records"), lambda row: title_identity(row, field))
        if result.intersection(ids) or len(ids) != min(250, total - len(result)):
            raise ValueError("Invalid or incomplete Arr exclusion page.")
        result.update(ids)
        if len(result) == total:
            return result
    raise ValueError("Arr exclusion list exceeds the sync limit.")


def _writable_role(catalog):
    # The caller has already pinned the pair and verified both mounted roots.
    # Derive the only possible target and verb here, never from Arr metadata.
    role = {"movie": "ad_radarr", "series": "ad_sonarr"}[catalog.kind]
    if (
        catalog.companion != role
        or os.environ.get("HEARALONG_CONTROLLER_ONLY") != "1"
        or os.environ.get("HEARALONG_PREPARE_ONLY") == "1"
        or os.environ.get("HEARALONG_COMPANION_SYNC") != "1"
        or not plugin_enabled("arr")
    ):
        check_arr_write()
    base, digest, _, _, _, key = catalog.bindings[role]
    if not key or sha256(key.encode("ascii")).hexdigest() != digest or approved_endpoint(role, base) != base:
        raise ValueError("Companion binding changed before sync.")
    return role


def _request(catalog, *, creating):
    role = _writable_role(catalog)
    base, *_, key = catalog.bindings[role]
    resource = catalog.kind if creating else f"{catalog.kind}/editor"
    return Request(
        _arr_url(base, resource),
        method="POST" if creating else "PUT",
        headers={"X-Api-Key": key, "Content-Type": "application/json"},
    )


def _series_options(primary):
    def season_number(row):
        number = row.get("seasonNumber")
        if type(number) is not int or not 0 <= number <= 9999 or type(row.get("monitored")) is not bool:
            raise ValueError("Invalid primary season monitoring.")
        return number

    seasons = row_index(primary.get("seasons"), season_number)
    series_type = primary.get("seriesType", "standard")
    season_folder = primary.get("seasonFolder", True)
    monitor_new = primary.get("monitorNewItems", "all")
    season_type = primary.get("seasonType") or "official"
    if (
        series_type not in ("standard", "daily", "anime")
        or type(season_folder) is not bool
        or monitor_new not in ("all", "none")
        or not isinstance(season_type, str)
        or not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", season_type)
    ):
        raise ValueError("Invalid primary series options.")
    return {
        "seriesType": series_type,
        "seasonFolder": season_folder,
        "seasonType": season_type,
        "monitorNewItems": monitor_new,
        "seasons": [{"seasonNumber": number, "monitored": row["monitored"]} for number, row in seasons.items()],
        # Sonarr's skip mode respects the supplied season flags instead of
        # applying a new monitoring rule to every episode after the first scan.
        "addOptions": {"monitor": "skip", "searchForMissingEpisodes": False, "searchForCutoffUnmetEpisodes": False},
    }


def _verify(catalog, row, external_id, profile_id, monitored, local_id=None):
    if (
        not isinstance(row, dict)
        or not positive_id(row.get("id"))
        or (local_id is not None and row["id"] != local_id)
        or title_identity(row, EXTERNAL_ID[catalog.kind]) != external_id
        or not positive_id(row.get("qualityProfileId"))
        or row["qualityProfileId"] != profile_id
        or row.get("monitored") is not monitored
    ):
        raise ValueError("Companion did not confirm the expected catalog entry.")
    catalog.validate_path(catalog.companion, row)


def verify_primary(catalog, primary):
    """A snapshot never authorizes a write. Re-read the source by its local ID."""
    record = title_identity(primary, "id")
    fresh = catalog.get(catalog.primary, f"{catalog.kind}/{record}")
    field = EXTERNAL_ID[catalog.kind]
    if (
        not isinstance(fresh, dict)
        or title_identity(fresh, "id") != record
        or title_identity(fresh, field) != title_identity(primary, field)
        or fresh.get("monitored") is not primary.get("monitored")
        or fresh.get("path") != primary.get("path")
    ):
        raise ValueError("The primary title changed during sync.")
    catalog.validate_path(catalog.primary, fresh)


def add_title(catalog, primary, profile_id, monitored, *, authorized):
    catalog.validate_path(catalog.primary, primary)
    title = primary.get("title")
    if (
        not isinstance(title, str)
        or not title.strip()
        or not positive_id(profile_id)
        or type(monitored) is not bool
        or (monitored and primary.get("monitored") is not True)
    ):
        raise ValueError("Invalid companion title, quality profile or monitoring choice.")
    field = EXTERNAL_ID[catalog.kind]
    external_id = title_identity(primary, field)
    body = {
        field: external_id,
        "title": title,
        "qualityProfileId": profile_id,
        "rootFolderPath": catalog.bindings[catalog.companion][2],
        "monitored": monitored,
        "tags": [],
    }
    if catalog.kind == "movie":
        body["addOptions"] = {"monitor": "movieOnly" if monitored else "none", "searchForMovie": False}
    else:
        body.update(_series_options(primary))
    request = _request(catalog, creating=True)
    request.data = json.dumps(body).encode()
    if authorized() is not True:
        raise RuntimeError("Companion sync authorization changed.")
    created = _json_response(request, catalog.companion, catalog.kind, timeout=20)
    _verify(catalog, created, external_id, profile_id, monitored)
    return created


def set_monitored(catalog, companion, monitored, *, authorized):
    """Update just one flag, never send a full stale title back to Arr."""
    catalog.validate_path(catalog.companion, companion)
    previous = companion.get("monitored")
    if type(monitored) is not bool or type(previous) is not bool:
        raise ValueError("Invalid companion monitoring choice.")
    if previous == monitored:
        return
    local_id = title_identity(companion, "id")
    profile_id = title_identity(companion, "qualityProfileId")
    external_id = title_identity(companion, EXTERNAL_ID[catalog.kind])
    fresh = catalog.get(_writable_role(catalog), f"{catalog.kind}/{local_id}")
    _verify(catalog, fresh, external_id, profile_id, previous, local_id)
    if fresh["path"] != companion["path"]:
        raise ValueError("Companion path changed during catalog sync.")
    field = "movieIds" if catalog.kind == "movie" else "seriesIds"
    request = _request(catalog, creating=False)
    request.data = json.dumps({field: [local_id], "monitored": monitored}).encode()
    if authorized() is not True:
        raise RuntimeError("Companion sync authorization changed.")
    updated = _json_response(request, catalog.companion, f"{catalog.kind}/editor", timeout=10)
    if not isinstance(updated, list) or len(updated) != 1:
        raise ValueError("Companion did not confirm a single monitoring change.")
    _verify(catalog, updated[0], external_id, profile_id, monitored, local_id)
