"""Read-only preview of companion candidates; never dispatches a search."""

import json
import sys
from argparse import ArgumentParser
from dataclasses import dataclass

from arr_topology import canonical_absolute, load_manifest, read_manifest_bindings, verify_remote
from companion_search import MANIFEST_PATH, positive_id, remote_call, search_identity, target_roles

MAX_TARGETS = 20


@dataclass(frozen=True)
class Target:
    kind: str
    external_id: int
    season: int | None = None
    episode: int | None = None

    @property
    def identity(self):
        return search_identity(self.kind, self.external_id, self.season, self.episode)


def parse_target(value):
    namespace, *parts = value.split(":")
    if (namespace, len(parts)) not in {("tmdb", 1), ("tvdb", 3)}:
        raise ValueError("Use tmdb:ID or tvdb:ID:SEASON:EPISODE.")
    target = Target("movie" if namespace == "tmdb" else "episode", *map(int, parts))
    if target.identity != value:
        raise ValueError("Use a canonical target identity.")
    return target


def match(rows, predicate):
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise RuntimeError("Arr returned an incomplete title or episode listing.")
    found = [row for row in rows if predicate(row)]
    if len(found) > 1:
        raise RuntimeError("Arr returned multiple records with the same identity.")
    return found[0] if found else None


def integer_matches(row, field, value):
    actual = row.get(field)
    return type(actual) is int and actual == value


class Preview:
    def __init__(self, bindings):
        self.bindings = bindings
        self.verified = set()
        self.responses = {}

    def read(self, role, path, **query):
        binding = self.bindings[role]
        if role not in self.verified:
            endpoint, _, root, local, marker, key = binding
            verify_remote(role, root, marker, local, key, endpoint)
            self.verified.add(role)
        request_key = (role, path, tuple(query.items()))
        if request_key not in self.responses:
            self.responses[request_key] = remote_call(role, binding, path, query=query)
        return self.responses[request_key]

    def lookup(self, role, target):
        movie = target.kind == "movie"
        resource, external_field = ("movie", "tmdbId") if movie else ("series", "tvdbId")
        title = match(
            self.read(role, resource, **{external_field: target.external_id}),
            lambda row: integer_matches(row, external_field, target.external_id),
        )
        if title is None:
            return None, None
        path = canonical_absolute(title.get("path"))
        root = canonical_absolute(self.bindings[role][2])
        if path == root or not path.is_relative_to(root):
            raise RuntimeError("Arr returned a title outside its verified root.")
        title_id = positive_id(title)
        if movie:
            return title, title
        coordinates = (("seriesId", title_id), ("seasonNumber", target.season), ("episodeNumber", target.episode))
        return title, match(
            self.read(role, "episode", seriesId=title_id),
            lambda row: all(integer_matches(row, field, value) for field, value in coordinates),
        )

    def classify(self, target):
        primary_role, companion_role = target_roles(target.kind)
        if primary_role not in self.bindings or companion_role not in self.bindings:
            return "integration-not-configured"
        primary, source = self.lookup(primary_role, target)
        if not primary_ready(primary, source, target.kind):
            return "primary-not-eligible"
        companion, record = self.lookup(companion_role, target)
        if companion is None:
            return "companion-title-not-added"
        if record is None:
            return "companion-episode-not-listed"
        state = companion_state(companion, record, target.kind)
        if state != "missing":
            return state
        profile_id = positive_id(companion, "qualityProfileId")
        profile = self.read(companion_role, f"qualityprofile/{profile_id}")
        if (
            not isinstance(profile, dict)
            or not integer_matches(profile, "id", profile_id)
            or profile.get("upgradeAllowed") is not False
        ):
            return "companion-profile-not-eligible"
        return "missing-monitored-companion"


def primary_ready(title, record, kind):
    if not title or not record or title.get("monitored") is not True or record.get("monitored") is not True:
        return False
    if kind == "movie":
        return record.get("hasFile") is True
    file_id = record.get("episodeFileId")
    return type(file_id) is int and file_id > 0


def companion_state(title, record, kind):
    if kind == "movie":
        if record.get("hasFile") is True or record.get("movieFile"):
            return "already-imported"
        is_missing = record.get("hasFile") is False
    else:
        file_id = record.get("episodeFileId")
        if type(file_id) is int and file_id > 0:
            return "already-imported"
        is_missing = type(file_id) is int and file_id == 0
    if not is_missing:
        raise RuntimeError("Arr returned an ambiguous companion file state.")
    if title.get("monitored") is not True or record.get("monitored") is not True:
        return "companion-not-monitored"
    return "missing"


def preview(manifest, targets):
    if not 1 <= len(targets) <= MAX_TARGETS:
        raise ValueError(f"Preview between 1 and {MAX_TARGETS} distinct targets.")
    identities = [target.identity for target in targets]
    if len(set(identities)) != len(identities):
        raise ValueError("Preview targets must be distinct.")
    inspection = Preview(read_manifest_bindings(manifest))
    return [
        {"identity": identity, "state": inspection.classify(target)}
        for identity, target in zip(identities, targets, strict=True)
    ]


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("targets", nargs="+", metavar="tmdb:ID or tvdb:ID:SEASON:EPISODE")
    args = parser.parse_args()
    if len(args.targets) > MAX_TARGETS:
        parser.error(f"Preview at most {MAX_TARGETS} targets.")
    try:
        result = preview(load_manifest(MANIFEST_PATH), [parse_target(value) for value in args.targets])
    except (OSError, ValueError, RuntimeError) as error:
        print(f"Arr preview failed: {error}", file=sys.stderr)
        return 1
    print(json.dumps({"previewOnly": True, "targets": result}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
