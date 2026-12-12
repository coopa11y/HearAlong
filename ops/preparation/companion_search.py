"""Opt-in operator search for one missing, already monitored companion title."""
from argparse import ArgumentParser
import json
from pathlib import Path
import sqlite3
import sys
import time

from arr_client import SEARCH_CONTRACTS, _request_api, companion_search_enabled
from arr_topology import canonical_absolute, load_manifest, read_manifest_bindings, verify_remote
import search_journal as journal


MANIFEST_PATH = "/secrets/bindings.json"
JOURNAL_PATH = Path("/arr-search/companion-search.sqlite")


class ImportPending(RuntimeError):
    pass


def search_identity(kind, external_id, season=None, episode=None):
    if type(external_id) is not int or not 0 < external_id <= 2147483647:
        raise ValueError("Supply one valid TMDB or TVDB ID.")
    if kind == "movie" and season is episode is None:
        return f"tmdb:{external_id}"
    if (kind == "episode" and type(season) is type(episode) is int
            and 0 <= season <= 999 and 1 <= episode <= 9999):
        return f"tvdb:{external_id}:{season}:{episode}"
    raise ValueError("An episode search needs a season and one episode number.")


def one(rows, predicate):
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise RuntimeError("Arr did not return a complete title listing.")
    matches = [row for row in rows if predicate(row)]
    if len(matches) != 1:
        raise RuntimeError("The title must already exist exactly once in each Arr instance.")
    return matches[0]


def positive_id(record, field="id"):
    value = record.get(field)
    if type(value) is not int or not 0 < value <= 2147483647:
        raise RuntimeError("Arr did not return a valid record ID.")
    return value


def remote_call(role, binding, path, **kwargs):
    return _request_api(role, binding[0], path, "GET", timeout=6, credential=binding[-1], **kwargs)


def fetch_title(role, binding, kind, external_id, season, episode):
    resource, field = ("movie", "tmdbId") if kind == "movie" else ("series", "tvdbId")
    listing = remote_call(role, binding, resource, query={field: external_id})
    title = one(listing, lambda row: row.get(field) == external_id)
    folder = canonical_absolute(title.get("path"))
    if not folder.is_relative_to(binding[2]) or str(folder) == binding[2]:
        raise RuntimeError("The Arr title path is outside its verified root.")
    if kind == "movie":
        return title, title
    series_id = positive_id(title)
    episodes = remote_call(role, binding, "episode", query={"seriesId": series_id})
    target = one(episodes, lambda row: (row.get("seriesId"), row.get("seasonNumber"), row.get("episodeNumber"))
                 == (series_id, season, episode))
    return title, target


def target_roles(kind):
    label = "radarr" if kind == "movie" else "sonarr"
    return f"primary_{label}", f"ad_{label}"


def bound_titles(bindings, kind, external_id, season, episode):
    primary_role, companion_role = target_roles(kind)
    if primary_role not in bindings or companion_role not in bindings:
        raise RuntimeError("This Arr integration is not configured.")
    for role in (primary_role, companion_role):
        endpoint, _, root, local, marker, key = bindings[role]
        verify_remote(role, root, marker, local, key, endpoint)
    return (primary_role, companion_role,
            fetch_title(primary_role, bindings[primary_role], kind, external_id, season, episode),
            fetch_title(companion_role, bindings[companion_role], kind, external_id, season, episode))


def verify_target(bindings, kind, external_id, season, episode):
    _, companion_role, (_, primary), (title, companion) = bound_titles(bindings, kind, external_id, season, episode)
    if kind == "movie":
        safe = primary.get("hasFile") is True and companion.get("hasFile") is False and not companion.get("movieFile")
    else:
        primary_file = primary.get("episodeFileId")
        safe = type(primary_file) is int and primary_file > 0 and type(companion.get("episodeFileId")) is int and companion["episodeFileId"] == 0
    if not safe or title.get("monitored") is not True or companion.get("monitored") is not True:
        raise RuntimeError("Requires an existing primary file and an already monitored, missing companion.")
    profile_id = positive_id(title, "qualityProfileId")
    profile = remote_call(companion_role, bindings[companion_role], f"qualityprofile/{profile_id}")
    if not isinstance(profile, dict) or profile.get("id") != profile_id or profile.get("upgradeAllowed") is not False:
        raise RuntimeError("The companion quality profile must have upgrades disabled.")
    return companion_role, positive_id(companion)


def submit(manifest, state_path, kind, external_id, season=None, episode=None, *, expected_pin=None):
    if not companion_search_enabled():
        raise RuntimeError("Companion searches are disabled in this deployment.")
    identity = search_identity(kind, external_id, season, episode)
    if journal.exists(state_path, identity):
        raise RuntimeError("This target was already reserved. Check Arr command history; it will not be resubmitted.")
    bindings = read_manifest_bindings(manifest)
    roles = target_roles(kind)
    pin = journal.binding_pin(bindings, roles)
    if expected_pin is not None and pin != expected_pin:
        raise journal.SearchHeld("The Arr binding changed after confirmation. Nothing was submitted.")
    role, target = verify_target(bindings, kind, external_id, season, episode)
    journal.reserve(state_path, identity, pin, target)
    try:
        if journal.binding_pin(read_manifest_bindings(manifest), roles) != pin:
            raise journal.SearchHeld("The Arr binding changed before search; nothing was submitted.")
    except (OSError, ValueError, RuntimeError):
        journal.cancel_unsent(state_path, identity)
        raise
    binding = bindings[role]
    name, field = SEARCH_CONTRACTS[role]
    journal.mark_dispatching(state_path, identity)
    outcome = _request_api(role, binding[0], "command", "POST", {"name": name, field: [target]},
                           timeout=10, credential=binding[-1])
    command_id = positive_id(outcome) if isinstance(outcome, dict) else None
    if not command_id:
        raise RuntimeError("Arr did not confirm the command. Check its history; the search will not be resubmitted.")
    journal.acknowledge(state_path, identity, command_id)
    return {"role": role, "commandId": command_id, "identity": identity}


def imported_relative(role, binding, title, record, kind):
    if kind == "movie":
        file = record.get("movieFile")
        if record.get("hasFile") is not True or not isinstance(file, dict):
            raise ImportPending("Arr has not imported the requested movie.")
    else:
        if record.get("episodeFileId") == 0:
            raise ImportPending("Arr has not imported the requested episode.")
        file_id = positive_id(record, "episodeFileId")
        file = remote_call(role, binding, f"episodefile/{file_id}")
        if not isinstance(file, dict) or file.get("id") != file_id:
            raise RuntimeError("Arr has not imported the requested episode.")
    official_path = file.get("path")
    if official_path:
        media = canonical_absolute(official_path)
    else:
        relative = file.get("relativePath")
        if not isinstance(relative, str) or not relative or relative.startswith("/"):
            raise RuntimeError("Arr returned an invalid file path.")
        media = canonical_absolute(str(canonical_absolute(title["path"]) / relative))
    folder = canonical_absolute(title["path"])
    if not media.is_relative_to(folder) or media == folder:
        raise RuntimeError("The imported file is outside its title folder.")
    relative = media.relative_to(binding[2])
    local = binding[3] / relative
    if not local.is_file():
        raise ImportPending("The imported Arr file is not present on the verified mount.")
    if local.resolve(strict=True) != local:
        raise journal.SearchHeld("The imported Arr file resolves through a link.")
    return relative.as_posix()


def collect(manifest, state_path, kind, external_id, season=None, episode=None):
    """Publish only exact, imported pairs associated with an existing search reservation."""
    if not companion_search_enabled():
        raise RuntimeError("Companion searches are disabled in this deployment.")
    identity = search_identity(kind, external_id, season, episode)
    if not journal.exists(state_path, identity):
        raise journal.SearchHeld("No companion search has been reserved for this title.")
    bindings = read_manifest_bindings(manifest)
    roles = target_roles(kind)
    pin = journal.binding_pin(bindings, roles)
    expected_id = journal.check_binding(state_path, identity, pin)
    primary, companion, primary_item, companion_item = bound_titles(bindings, kind, external_id, season, episode)
    if positive_id(companion_item[1]) != expected_id:
        raise journal.SearchHeld("Arr changed the companion record ID after reservation.")
    left = imported_relative(primary, bindings[primary], *primary_item, kind)
    right = imported_relative(companion, bindings[companion], *companion_item, kind)
    if (bindings[primary][3] / left).samefile(bindings[companion][3] / right):
        raise RuntimeError("Both Arr roles point to the same physical file.")
    if journal.binding_pin(read_manifest_bindings(manifest), roles) != pin:
        raise journal.SearchHeld("The Arr binding changed during collection. No pair was published.")
    journal.complete(state_path, identity, kind, left, right)
    return {"role": companion, "identity": identity, "pairPublished": True}


def resume_pending(manifest, state_path):
    counts = {"collected": 0, "pending": 0, "held": 0}
    for identity in journal.pending(state_path):
        try:
            source, *numbers = identity.split(":")
            if (source, len(numbers)) not in (("tmdb", 1), ("tvdb", 3)):
                raise ValueError("Invalid journal identity.")
            collect(manifest, state_path, "movie" if source == "tmdb" else "episode", *map(int, numbers))
            counts["collected"] += 1
        except (journal.SearchHeld, ValueError):
            journal.defer(state_path, identity, held=True)
            counts["held"] += 1
        except (OSError, RuntimeError):
            journal.defer(state_path, identity)
            counts["pending"] += 1
    return counts


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("movie", "episode"))
    parser.add_argument("external_id", type=int)
    parser.add_argument("--season", type=int)
    parser.add_argument("--episode", type=int)
    parser.add_argument("--collect", action="store_true", help="Publish the imported pair for preparation; never submit another search.")
    parser.add_argument("--wait-for-import", type=int, default=0, metavar="SECONDS",
                        help="Wait up to 900 seconds for import and hand off the pair to preparation.")
    args = parser.parse_args()
    if not companion_search_enabled():
        raise RuntimeError("Companion searches are disabled in this deployment.")
    if not 0 <= args.wait_for_import <= 900:
        parser.error("--wait-for-import must be between 0 and 900 seconds")
    parameters = (load_manifest(MANIFEST_PATH), JOURNAL_PATH,
                  args.kind, args.external_id, args.season, args.episode)
    if not args.collect:
        print(json.dumps(submit(*parameters)), flush=True)
    if args.collect or args.wait_for_import:
        deadline = time.monotonic() + args.wait_for_import
        while True:
            try:
                print(json.dumps(collect(*parameters)), flush=True)
                break
            except ImportPending:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise
                time.sleep(min(5, remaining))


if __name__ == "__main__":
    try:
        main()
    except (OSError, sqlite3.Error, ValueError, RuntimeError) as error:
        print(f"Companion search refused or interrupted: {error}", file=sys.stderr)
        sys.exit(1)
