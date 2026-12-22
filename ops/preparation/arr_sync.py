"""Opt-in, one-way companion catalog sync inside the existing Arr controller."""

import json
import os
import re
import sqlite3
import time
from hashlib import sha256
from pathlib import Path
from uuid import UUID

from aligned_artifacts import atomic_json
from arr_catalog import ROLE_SUFFIX, Catalog, positive_id, row_index, title_identity
from arr_client import ArrApiError
from arr_inventory import MANIFEST
from arr_settings import read_document
from arr_sync_api import add_title, exclusions, set_monitored, verify_primary
from arr_sync_journal import journal, remember, select_titles, totals
from arr_sync_plan import decide, validate_title
from arr_topology import load_manifest, read_manifest_bindings
from plugin_runtime import plugin_enabled
from search_journal import binding_pin

DOCUMENT = "companion-sync.json"
MAX_WRITES = 8
FAILURES = (OSError, RuntimeError, ValueError, sqlite3.Error)


def read_policy(path):
    try:
        value = read_document(path)
    except FileNotFoundError:
        return {}
    if (
        not isinstance(value, dict)
        or set(value) != {"version", "revision", "options"}
        or type(value["version"]) is not int
        or value["version"] != 1
        or str(UUID(str(value["revision"]), version=4)) != value["revision"]
        or not isinstance(value["options"], dict)
        or not set(value["options"]) <= set(ROLE_SUFFIX.values())
    ):
        raise ValueError("Invalid companion catalog policy.")
    for option in value["options"].values():
        if (
            not isinstance(option, dict)
            or set(option) != {"ongoing", "backfill", "profileId", "pin"}
            or not positive_id(option["profileId"])
            or not isinstance(option["pin"], str)
            or not re.fullmatch("[a-f0-9]{64}", option["pin"])
            or type(option["ongoing"]) is not bool
            or type(option["backfill"]) is not bool
            or not (option["ongoing"] or option["backfill"])
        ):
            raise ValueError("Invalid companion catalog options.")
    return value


def quality_profiles(catalog):
    profiles = row_index(catalog.get(catalog.companion, "qualityprofile"), lambda item: title_identity(item, "id"))
    if not 1 <= len(profiles) <= 100:
        raise ValueError("Invalid companion profiles.")
    result = []
    for key, profile in profiles.items():
        name = profile.get("name")
        if not positive_id(key) or not isinstance(name, str) or not 1 <= len(name.strip()) <= 120:
            raise ValueError("Invalid companion profile.")
        result.append({"id": key, "name": name.strip()})
    return sorted(result, key=lambda item: item["id"])


def apply_action(db, row, action, catalog, primary, companion, options, authorized):
    remote = companion.get("id") if companion else None
    if action == "recovered":
        counter = "add" if row["state"] == "adding" else "update"
        remember(db, row, "follow", remote=remote, expected=row["expected"], counter=counter)
    elif action in ("add", "update"):
        desired = primary["monitored"]
        if not authorized():
            raise RuntimeError("Companion sync authorization changed.")
        dispatched = False

        def reserve_dispatch():
            nonlocal dispatched
            # Called only after the fresh GET, validation and request construction.
            # A failed preflight is retryable; an uncertain write must never replay.
            if not authorized():
                return False
            remember(
                db,
                row,
                "adding" if action == "add" else "changing",
                remote=remote,
                expected=desired,
                profile=options["profileId"] if action == "add" else None,
            )
            dispatched = True
            return True

        try:
            verify_primary(catalog, primary)
            if action == "add":
                result = add_title(catalog, primary, options["profileId"], desired, authorized=reserve_dispatch)
                remote = result["id"]
            else:
                set_monitored(catalog, companion, desired, authorized=reserve_dispatch)
        except (ValueError, OSError, ArrApiError) as error:
            if dispatched or not authorized():
                raise
            # A stale catalog may still list a removed title. Advance past that
            # GET only; retain its remote ID so a later scan protects the removal.
            if isinstance(error, ArrApiError) and error.status != 404:
                raise
            # Rotate after a transient read error. Only malformed title data
            # needs review; neither failure allows a write to be inferred.
            state = "invalid" if isinstance(error, ValueError) else row["state"]
            remember(db, row, state, remote=row["remote"], expected=row["expected"])
            if isinstance(error, OSError):
                db.commit()
                raise
            return
        remember(db, row, "follow", remote=remote, expected=desired, counter=action)
    elif action != row["state"]:
        if action == "follow":
            remember(db, row, action, remote=remote, expected=companion["monitored"])
        else:
            remember(db, row, action, remote=row["remote"], expected=row["expected"])


def reconcile(db, catalog, scope, options, authorized):
    left = catalog.titles(catalog.primary)
    right = catalog.titles(catalog.companion)
    excluded = exclusions(catalog)
    rows = select_titles(db, scope, options, left, right)
    writes = 0
    deadline = time.monotonic() + 15
    for row in rows:
        if writes >= MAX_WRITES or time.monotonic() >= deadline:
            return "running"
        key = row["external"]
        primary, companion = left[key], right.get(key)
        try:
            validate_title(catalog, catalog.primary, primary)
            action = decide(catalog, row, primary, companion, excluded, options["ongoing"])
        except OSError, ValueError, RuntimeError:
            if row["state"] in ("adding", "changing", "held"):
                continue  # Keep the reservation across invalid or incomplete observations.
            action = "invalid"
        apply_action(db, row, action, catalog, primary, companion, options, authorized)
        writes += action in ("add", "update")
    return "ready"


def pair_status(db, bindings, kind, options, authorized, report_path=None):
    suffix = ROLE_SUFFIX[kind]
    roles = (f"primary_{suffix}", f"ad_{suffix}")
    # Credentials, endpoint aliases and mount device numbers can change while
    # the same two verified storage markers still identify the catalog pair.
    scope = sha256(json.dumps([(role, bindings[role][4]) for role in roles]).encode()).hexdigest()
    binding = binding_pin(bindings, roles)
    pair = {"pin": binding, "profiles": [], "state": "unavailable"}
    try:
        if not options:
            select_titles(db, scope, None, {})
        catalog = Catalog(bindings, kind)
        profiles = quality_profiles(catalog)
        # Changing a profile name or ID requires a fresh selection, but must
        # not lose the record of operator overrides for this installation.
        pin = sha256((binding + json.dumps(profiles)).encode()).hexdigest()
        pair.update(pin=pin, profiles=profiles)
        if not options:
            pair["state"] = "disabled"
        elif options["pin"] != pin or not any(p["id"] == options["profileId"] for p in profiles):
            pair["state"] = "review"
        else:
            with db:
                pair["state"] = reconcile(db, catalog, scope, options, authorized)
    except FAILURES:
        pair.update(state="unavailable", profiles=[])
    pair.update(totals(db, scope, report_path), checkedAt=int(time.time()))
    if pair["failed"] and pair["state"] == "ready":
        pair["state"] = "review"
    return pair


def enabled():
    return (
        os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1"
        and os.environ.get("HEARALONG_COMPANION_SYNC") == "1"
        and plugin_enabled("arr")
    )


def run_sync(state_dir, manifest=MANIFEST):
    status = {"version": 1, "enabled": False, "pairs": {}}
    if not enabled():
        if (state_dir / DOCUMENT).is_file():
            atomic_json(state_dir / DOCUMENT, status)
        return
    try:
        configured = os.environ.get("HEARALONG_INVENTORY_POLICY_FILE")
        if not configured:
            raise ValueError("Missing companion policy mount.")
        policy_path = Path(configured).with_name(DOCUMENT)
        policy = read_policy(policy_path)
        bindings = read_manifest_bindings(load_manifest(manifest))

        def authorized():
            return (
                enabled()
                and policy == read_policy(policy_path)
                and bindings == read_manifest_bindings(load_manifest(manifest))
            )

        with journal(state_dir / "companion-sync.sqlite") as db:
            for kind, suffix in ROLE_SUFFIX.items():
                if f"primary_{suffix}" in bindings:
                    options = policy.get("options", {}).get(suffix)
                    report = state_dir / f"companion-sync-{suffix}.sqlite"
                    status["pairs"][suffix] = pair_status(db, bindings, kind, options, authorized, report)
        status["enabled"] = True
    except FAILURES:
        status["pairs"] = {}
    atomic_json(state_dir / DOCUMENT, status)
