"""Opt-in operator search for one missing, already monitored companion title."""

import json
import os
import sqlite3
import sys
import time
from argparse import ArgumentParser
from collections.abc import Callable
from hashlib import sha256
from pathlib import Path
from threading import Lock
from urllib.request import Request

import search_journal as journal
from arr_client import ArrApiError, _arr_url, _json_response, _request_api
from arr_topology import approved_endpoint, canonical_absolute, load_manifest, read_manifest_bindings, verify_remote
from plugin_runtime import plugin_enabled

MANIFEST_PATH = "/secrets/bindings.json"
JOURNAL_PATH = Path("/arr-search/companion-search.sqlite")
SEARCH_CONTRACTS = {"ad_radarr": ("MoviesSearch", "movieIds"), "ad_sonarr": ("EpisodeSearch", "episodeIds")}


class NotSubmitted(RuntimeError):
    """The command provably never reached the transport."""


class TitleUnavailable(RuntimeError):
    """A specific title is missing, has moved, or no longer qualifies for search."""


class ImportPending(TitleUnavailable):
    pass


def companion_search_enabled():
    return (
        os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1"
        and os.environ.get("HEARALONG_PREPARE_ONLY") != "1"
        and os.environ.get("HEARALONG_COMPANION_SEARCH") == "1"
        and plugin_enabled("arr")
    )


def search_identity(kind, external_id, season=None, episode=None):
    if type(external_id) is not int or not 0 < external_id <= 2147483647:
        raise ValueError("Supply one valid TMDB or TVDB ID.")
    if kind == "movie" and season is episode is None:
        return f"tmdb:{external_id}"
    if kind == "episode" and type(season) is type(episode) is int and 0 <= season <= 999 and 1 <= episode <= 9999:
        return f"tvdb:{external_id}:{season}:{episode}"
    raise ValueError("An episode search needs a season and one episode number.")


def one(rows, predicate):
    if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
        raise RuntimeError("Arr did not return a complete title listing.")
    matches = [row for row in rows if predicate(row)]
    if len(matches) != 1:
        raise TitleUnavailable("The title must already exist exactly once in each Arr instance.")
    return matches[0]


def positive_id(record, field="id", *, error=RuntimeError):
    value = record.get(field)
    if type(value) is not int or not 0 < value <= 2147483647:
        raise error("Arr did not return a valid record ID.")
    return value


def remote_call(role, binding, path, **kwargs):
    return _request_api(role, binding[0], path, "GET", timeout=6, credential=binding[-1], **kwargs)


def title_path(value):
    try:
        return canonical_absolute(value)
    except ValueError as error:
        raise journal.SearchHeld("Arr returned an invalid title path.") from error


def fetch_title(role, binding, kind, external_id, season, episode):
    resource, field = ("movie", "tmdbId") if kind == "movie" else ("series", "tvdbId")
    listing = remote_call(role, binding, resource, query={field: external_id})
    title = one(listing, lambda row: row.get(field) == external_id)
    folder = title_path(title.get("path"))
    if not folder.is_relative_to(binding[2]) or str(folder) == binding[2]:
        raise TitleUnavailable("The Arr title path is outside its verified root.")
    if kind == "movie":
        return title, title
    series_id = positive_id(title, error=TitleUnavailable)
    episodes = remote_call(role, binding, "episode", query={"seriesId": series_id})
    target = one(
        episodes,
        lambda row: (
            (row.get("seriesId"), row.get("seasonNumber"), row.get("episodeNumber")) == (series_id, season, episode)
        ),
    )
    return title, target


def target_roles(kind):
    label = "radarr" if kind == "movie" else "sonarr"
    return f"primary_{label}", f"ad_{label}"


def refresh_imports(bindings):
    if not JOURNAL_PATH.is_file():
        return
    scopes = {}
    for kind in ("movie", "episode"):
        roles = target_roles(kind)
        if all(role in bindings for role in roles):
            try:
                scopes[kind] = journal.import_binding(bindings, roles)[0]
            except OSError, ValueError:
                continue  # Missing or replaced storage suspends this pair only.
    journal.refresh_import_bindings(JOURNAL_PATH, scopes)


def bound_titles(bindings, kind, external_id, season, episode):
    primary_role, companion_role = target_roles(kind)
    if primary_role not in bindings or companion_role not in bindings:
        raise RuntimeError("This Arr integration is not configured.")
    for role in (primary_role, companion_role):
        endpoint, _, root, local, marker, key = bindings[role]
        verify_remote(role, root, marker, local, key, endpoint)
    return (
        primary_role,
        companion_role,
        fetch_title(primary_role, bindings[primary_role], kind, external_id, season, episode),
        fetch_title(companion_role, bindings[companion_role], kind, external_id, season, episode),
    )


def record_ids(primary_item, companion_item):
    # For Sonarr, bind both series IDs as well as both episode IDs. For
    # Radarr the title and the playable record are the same movie.
    return json.dumps([positive_id(item, error=TitleUnavailable) for item in (*primary_item, *companion_item)])


def verify_target(bindings, kind, external_id, season, episode):
    primary_role, companion_role, (series, primary), (title, companion) = bound_titles(
        bindings, kind, external_id, season, episode
    )
    if series.get("monitored") is not True or primary.get("monitored") is not True:
        raise TitleUnavailable("Primary monitoring is no longer enabled for this title.")
    if kind == "movie":
        safe = primary.get("hasFile") is True and companion.get("hasFile") is False and not companion.get("movieFile")
    else:
        primary_file = primary.get("episodeFileId")
        safe = (
            type(primary_file) is int
            and primary_file > 0
            and type(companion.get("episodeFileId")) is int
            and companion["episodeFileId"] == 0
        )
    if not safe or title.get("monitored") is not True or companion.get("monitored") is not True:
        raise TitleUnavailable("Requires an existing primary file and an already monitored, missing companion.")
    profile_id = positive_id(title, "qualityProfileId", error=TitleUnavailable)
    profile = remote_call(companion_role, bindings[companion_role], f"qualityprofile/{profile_id}")
    if not isinstance(profile, dict) or profile.get("id") != profile_id or profile.get("upgradeAllowed") is not False:
        raise TitleUnavailable("The companion quality profile must have upgrades disabled.")
    records = record_ids((series, primary), (title, companion))
    scope = journal.binding_pin(bindings, (primary_role, companion_role), credentials=False)
    return companion_role, companion["id"], scope, records


def _search_request(role, binding, target):
    if not companion_search_enabled():
        raise RuntimeError("Companion searches are disabled in this deployment.")
    if role not in SEARCH_CONTRACTS or type(target) is not int or not 0 < target <= 2147483647:
        raise ValueError("Only one verified companion title can be searched.")
    base, digest, _, _, _, key = binding
    if not key or sha256(key.encode("ascii")).hexdigest() != digest or approved_endpoint(role, base) != base:
        raise ValueError("Companion binding changed before search.")
    name, field = SEARCH_CONTRACTS[role]
    return Request(
        _arr_url(base, "command"),
        method="POST",
        data=json.dumps({"name": name, field: [target]}).encode(),
        headers={"X-Api-Key": key, "Content-Type": "application/json"},
    )


def submit(
    manifest,
    state_path,
    kind,
    external_id,
    season=None,
    episode=None,
    *,
    expected_pin=None,
    retry_command: int | None = None,
    authorize: Callable[[], bool] | None = None,
    attempt_id=None,
):
    identity = search_identity(kind, external_id, season, episode)
    if retry_command is not None and (not expected_pin or not callable(authorize)):
        raise journal.SearchHeld("A retry requires the original binding and current schedule authorization.")
    if retry_command is None and journal.exists(state_path, identity, for_submission=True):
        raise RuntimeError("This target was already reserved. Check Arr command history; it will not be resubmitted.")
    if not companion_search_enabled():
        raise NotSubmitted("Companion searches are disabled in this deployment.")
    try:
        bindings = read_manifest_bindings(manifest)
        roles = target_roles(kind)
        pin = journal.binding_pin(bindings, roles)
        if expected_pin is not None and pin != expected_pin:
            raise journal.SearchHeld("The Arr binding changed after confirmation. Nothing was submitted.")
        role, target, scope, records = verify_target(bindings, kind, external_id, season, episode)
    except (OSError, RuntimeError, ValueError) as error:
        raise NotSubmitted(str(error)) from error
    with journal.submission_guard(state_path) as free:
        if not free:
            if retry_command is None:
                raise NotSubmitted("Another submission or recovery is in progress. No command was sent.")
            raise journal.SearchHeld("Another submission or recovery is in progress. No command was sent.")
        journal.reserve(state_path, identity, pin, target, retry_command=retry_command, attempt_id=attempt_id)
        charged_retry = False
        try:
            current = read_manifest_bindings(manifest)
            if journal.binding_pin(current, roles) != pin:
                raise journal.SearchHeld("The Arr binding changed before search; nothing was submitted.")
            request = _search_request(role, current[role], target)
            if authorize is not None:
                if authorize() is not True:
                    raise NotSubmitted("The schedule no longer authorizes this search.")
                charged_retry = retry_command is not None and attempt_id is not None
                if not companion_search_enabled():
                    raise NotSubmitted("Companion searches are disabled in this deployment.")
        except (OSError, ValueError, RuntimeError, sqlite3.Error) as error:
            # Admission replaced the previous command in the shared queue. Keep both
            # attempts in the private reservation until recovery restores them together.
            if charged_retry or journal.cancel_unsent(state_path, identity, retry_command=retry_command):
                raise NotSubmitted(str(error)) from error
            raise
        # Commit before entering the transport. No error past this boundary proves non-delivery.
        journal.mark_dispatching(
            state_path, identity, retry_command=retry_command, collection_scope=scope, records=records
        )
    outcome = _json_response(request, role, "command", 10)
    command_id = positive_id(outcome) if isinstance(outcome, dict) else None
    if not command_id or command_id == retry_command:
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
        file_id = positive_id(record, "episodeFileId", error=TitleUnavailable)
        try:
            file = remote_call(role, binding, f"episodefile/{file_id}")
        except ArrApiError as error:
            if error.status == 404:
                raise ImportPending("The episode file is no longer available.") from error
            raise
        if not isinstance(file, dict) or file.get("id") != file_id:
            raise ImportPending("Arr has not imported the requested episode.")
    official_path = file.get("path")
    if official_path:
        media = title_path(official_path)
    else:
        relative = file.get("relativePath")
        if not isinstance(relative, str) or not relative or relative.startswith("/"):
            raise TitleUnavailable("Arr returned an invalid file path.")
        media = title_path(str(title_path(title["path"]) / relative))
    folder = title_path(title["path"])
    if not media.is_relative_to(folder) or media == folder:
        raise TitleUnavailable("The imported file is outside its title folder.")
    relative = media.relative_to(binding[2])
    local = binding[3] / relative
    if not local.is_file():
        raise ImportPending("The imported Arr file is not present on the verified mount.")
    if local.resolve(strict=True) != local:
        raise journal.SearchHeld("The imported Arr file resolves through a link.")
    return relative.as_posix()


def collect(manifest, state_path, kind, external_id, season=None, episode=None, *, reconcile=False):
    """Publish only exact, imported pairs associated with an existing search reservation."""
    if not companion_search_enabled():
        raise RuntimeError("Companion searches are disabled in this deployment.")
    identity = search_identity(kind, external_id, season, episode)
    if not journal.exists(state_path, identity):
        raise journal.SearchHeld("No companion search has been reserved for this title.")
    bindings = read_manifest_bindings(manifest)
    roles = target_roles(kind)
    pin = journal.binding_pin(bindings, roles)
    scope = journal.binding_pin(bindings, roles, credentials=False) if reconcile else None
    reservation = journal.check_binding(state_path, identity, pin, collection_scope=scope)
    primary, companion, primary_item, companion_item = bound_titles(bindings, kind, external_id, season, episode)
    if positive_id(companion_item[1]) != reservation.record or (
        reservation.records is not None and record_ids(primary_item, companion_item) != reservation.records
    ):
        raise journal.SearchHeld("Arr changed a title or episode record after reservation. Do not resubmit.")
    left = imported_relative(primary, bindings[primary], *primary_item, kind)
    right = imported_relative(companion, bindings[companion], *companion_item, kind)
    if (bindings[primary][3] / left).samefile(bindings[companion][3] / right):
        raise RuntimeError("Both Arr roles point to the same physical file.")
    binding = journal.import_binding(bindings, roles)
    if journal.binding_pin(read_manifest_bindings(manifest), roles) != pin:
        raise journal.SearchHeld("The Arr binding changed during collection. No pair was published.")
    journal.complete(state_path, identity, kind, left, right, pin=pin, binding=binding, reservation=reservation)
    return {"role": companion, "identity": identity, "pairPublished": True}


_collecting = Lock()


def resume_pending(manifest, state_path):
    # The long-running maintenance pass also collects operator requests.
    # Don't race it from the interactive request loop or wait behind it.
    if not _collecting.acquire(blocking=False):
        return {}
    try:
        return collect_pending(manifest, state_path)
    finally:
        _collecting.release()


def collect_pending(manifest, state_path):
    counts = {"collected": 0, "pending": 0, "held": 0}
    for identity in journal.pending(state_path):
        try:
            source, *numbers = identity.split(":")
            if (source, len(numbers)) not in (("tmdb", 1), ("tvdb", 3)):
                raise ValueError("Invalid journal identity.")
            collect(manifest, state_path, "movie" if source == "tmdb" else "episode", *map(int, numbers))
            counts["collected"] += 1
        except journal.SearchHeld, ValueError:
            journal.defer(state_path, identity, held=True)
            counts["held"] += 1
        except OSError, RuntimeError:
            journal.defer(state_path, identity)
            counts["pending"] += 1
    return counts


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("kind", choices=("movie", "episode"))
    parser.add_argument("external_id", type=int)
    parser.add_argument("--season", type=int)
    parser.add_argument("--episode", type=int)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument(
        "--collect",
        action="store_true",
        help="Verify the original records and files after import or API key rotation, without another search.",
    )
    mode.add_argument(
        "--release-unsent", action="store_true", help="Release only a stopped, never-dispatched CLI search."
    )
    parser.add_argument(
        "--wait-for-import",
        type=int,
        default=0,
        metavar="SECONDS",
        help="Wait up to 900 seconds for import and hand off the pair to preparation.",
    )
    args = parser.parse_args()
    if not companion_search_enabled():
        raise RuntimeError("Companion searches are disabled in this deployment.")
    if not 0 <= args.wait_for_import <= 900:
        parser.error("--wait-for-import must be between 0 and 900 seconds")
    if args.release_unsent:
        if args.wait_for_import or os.environ.get("HEARALONG_UI_COMPANION_SEARCH") == "1":
            parser.error("Use only for command-line-only searches. The browser queue recovers automatically.")
        identity = search_identity(args.kind, args.external_id, args.season, args.episode)
        journal.release_cli_reservation(JOURNAL_PATH, identity)
        print(json.dumps({"identity": identity, "releasedUnsent": True}), flush=True)
        return
    parameters = (load_manifest(MANIFEST_PATH), JOURNAL_PATH, args.kind, args.external_id, args.season, args.episode)
    if not args.collect:
        print(json.dumps(submit(*parameters)), flush=True)
    if args.collect or args.wait_for_import:
        deadline = time.monotonic() + args.wait_for_import
        while True:
            try:
                print(json.dumps(collect(*parameters, reconcile=args.collect)), flush=True)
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
