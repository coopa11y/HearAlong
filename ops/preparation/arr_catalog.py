"""Read a bounded slice of the primary/companion Arr catalog."""

from arr_client import _request_api
from arr_topology import canonical_absolute, verify_remote

BATCH_SIZES = {"movie": 128, "series": 8}
ROLE_SUFFIX = {"movie": "radarr", "series": "sonarr"}


def positive_id(value):
    return type(value) is int and 0 < value <= 2147483647


def row_index(rows, identity):
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise ValueError("Arr returned an incomplete catalog.")
    by_id = {}
    for row in rows:
        key = identity(row)
        if key in by_id:
            raise ValueError("Arr returned duplicate catalog identities.")
        by_id[key] = row
    return by_id


def title_identity(row, field):
    value = row.get(field)
    if not positive_id(value):
        raise ValueError("Arr returned an invalid external title ID.")
    return value


def episode_identity(row, series_id):
    season, episode = row.get("seasonNumber"), row.get("episodeNumber")
    if (
        not positive_id(row.get("seriesId"))
        or row["seriesId"] != series_id
        or type(season) is not int
        or not 0 <= season <= 999
        or type(episode) is not int
        or not 1 <= episode <= 9999
    ):
        raise ValueError("Arr returned an invalid episode identity.")
    return season, episode


def media_state(title, item, kind):
    if title is None:
        return "title-not-added"
    if item is None:
        return "episode-not-listed"
    if kind == "movie":
        present = item.get("hasFile")
        if type(present) is not bool:
            return "unknown"
    else:
        file_id = item.get("episodeFileId")
        if type(file_id) is not int or file_id < 0:
            return "unknown"
        present = file_id > 0
    if present:
        return "imported"
    if title.get("monitored") is not True or item.get("monitored") is not True:
        return "not-monitored"
    return "missing"


def observation(primary, item, companion, candidate, kind):
    if primary.get("monitored") is not True or item.get("monitored") is not True:
        return "ineligible"
    state = media_state(primary, item, kind)
    if state == "imported":
        return media_state(companion, candidate, kind)
    return "unknown" if state == "unknown" else "ineligible"


def display_title(row):
    title = row.get("title")
    year = row.get("year")
    if not isinstance(title, str) or not title.strip():
        return ""
    title = " ".join(title.split())[:200]
    return f"{title} ({year})" if type(year) is int and 1800 <= year <= 9999 else title


class Catalog:
    def __init__(self, bindings, kind):
        self.bindings = bindings
        self.kind = kind
        suffix = ROLE_SUFFIX[kind]
        self.primary, self.companion = f"primary_{suffix}", f"ad_{suffix}"
        for role in (self.primary, self.companion):
            endpoint, _, root, local, marker, key = bindings[role]
            verify_remote(role, root, marker, local, key, endpoint)

    def get(self, role, resource, query=None):
        endpoint, *_, key = self.bindings[role]
        return _request_api(
            role,
            endpoint,
            resource,
            "GET",
            query=query,
            timeout=6,
            credential=key,
            catalog=resource == self.kind and query is None,
        )

    def titles(self, role):
        field = "tmdbId" if self.kind == "movie" else "tvdbId"
        rows = self.get(role, self.kind)
        row_index(rows, lambda row: title_identity(row, "id"))
        return row_index(rows, lambda row: title_identity(row, field))

    def episodes(self, role, title):
        if title is None:
            return {}
        series_id = title.get("id")
        if not positive_id(series_id):
            raise ValueError("Arr returned an invalid series ID.")
        return row_index(
            self.get(role, "episode", {"seriesId": series_id}), lambda row: episode_identity(row, series_id)
        )

    def validate_path(self, role, title):
        folder = canonical_absolute(title.get("path"))
        root = canonical_absolute(self.bindings[role][2])
        if folder == root or not folder.is_relative_to(root):
            raise ValueError("Arr title path is outside the verified root.")

    def observations(self, external_id, primary, companion):
        self.validate_path(self.primary, primary)
        if companion:
            self.validate_path(self.companion, companion)
        return self.observed_media(external_id, primary, companion)

    def observed_media(self, external_id, primary, companion):
        """Read-only observations for a previously path-checked inventory view."""
        title = display_title(primary)
        if self.kind == "movie":
            state = observation(primary, primary, companion, companion, "movie")
            return [(f"tmdb:{external_id}", state, title)]
        if primary.get("monitored") is not True:
            return []
        left = self.episodes(self.primary, primary)
        right = self.episodes(self.companion, companion)
        return [
            (
                f"tvdb:{external_id}:{season}:{episode}",
                observation(primary, row, companion, right.get((season, episode)), "series"),
                f"{title} · S{season:02d}E{episode:02d}" if title else "",
            )
            for (season, episode), row in left.items()
        ]
