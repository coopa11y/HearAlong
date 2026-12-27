"""Controller-owned validation of administrator connection changes."""

import json
import os
import re
import stat
import time
from hashlib import sha256
from itertools import islice
from pathlib import Path

from aligned_artifacts import atomic_json
from arr_topology import (
    approved_endpoint,
    complete_pairs,
    file_roles,
    load_manifest,
    read_binding,
    read_manifest_bindings,
    verify_remote,
)

MANIFEST = "/secrets/bindings.json"
REVISION = re.compile(r"[0-9a-f-]{36}")
MAX_BYTES = 16384
PARTIAL = re.compile(r"(?:pending|test)\.json\.[a-f0-9-]{36}\.partial")


def controller_root(variable):
    value = os.environ.get(variable)
    if not value or os.environ.get("HEARALONG_CONTROLLER_ONLY") != "1":
        return None
    root = Path(value)
    if not root.is_dir() or root.resolve(strict=True) != root:
        raise ValueError("The private Arr settings mount is unavailable.")
    return root


def settings_root():
    root = controller_root("HEARALONG_ARR_ACTIVE_DIR")
    intake = controller_root("HEARALONG_ARR_SETTINGS_DIR")
    if root and intake and (root.samefile(intake) or root in intake.parents or intake in root.parents):
        raise ValueError("Arr credentials and intake require separate mounts.")
    return root


def read_document(filename):
    if filename.is_symlink():
        raise ValueError("Invalid linked Arr settings document.")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(filename, flags), "rb") as handle:
        info = os.fstat(handle.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_BYTES:
            raise ValueError("Invalid private Arr settings document.")
        raw = handle.read(MAX_BYTES + 1)
    if len(raw) > MAX_BYTES:
        raise ValueError("Arr settings exceed the allowed size.")
    return json.loads(raw)


def manifest_pin(manifest):
    return sha256(json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def active_overrides(manifest):
    root = settings_root()
    if root is None:
        return None
    try:
        active = read_document(root / "active.json")
    except FileNotFoundError:
        return None
    if not isinstance(active, dict) or active.get("version") != 1:
        raise ValueError("Invalid saved Arr settings.")
    if active.get("manifestPin") != manifest_pin(manifest):
        return None
    rows = active.get("roles")
    if not isinstance(rows, dict) or not complete_pairs(rows):
        raise ValueError("Saved Arr roles are incomplete.")
    return rows


def requested_roles(manifest, request):
    base = {"version", "revision", "roles"}
    if not isinstance(request, dict) or not REVISION.fullmatch(str(request.get("revision"))):
        raise ValueError("Invalid Arr settings request.")
    roles = request.get("roles")
    if not isinstance(roles, dict) or not complete_pairs(roles):
        raise ValueError("Supply complete Radarr or Sonarr role pairs.")
    kind = request.get("kind")
    if request.get("resetInventory") is True and roles:
        base.add("resetInventory")
    if (
        request.get("version") != 2
        or set(request) != base | {"kind", "expectedRevision"}
        or kind not in ("radarr", "sonarr")
        or any(not role.endswith("_" + kind) for role in roles)
    ):
        raise ValueError("Edit exactly one Arr integration.")
    return candidate_roles(manifest, kind, roles)


def candidate_roles(manifest, kind, roles):
    previous = active_overrides(manifest)
    configured = previous if previous is not None else file_roles(manifest["roles"])
    retained = {}
    for role, binding in manifest["roles"].items():
        if not role.endswith("_" + kind) and role in configured:
            endpoint, _, root, _, _, key = read_binding(role, binding, previous[role] if previous is not None else None)
            retained[role] = {"endpoint": endpoint, "libraryRoot": root, "key": key}
    return {**retained, **roles}


def resolve_candidate(manifest, roles):
    previous = active_overrides(manifest) or {}
    candidate = {}
    for role, row in roles.items():
        if (
            not isinstance(row, dict)
            or set(row) != {"endpoint", "libraryRoot", "key"}
            or not isinstance(row["key"], str)
        ):
            raise ValueError("Invalid Arr connection fields.")
        key = row["key"]
        if not key:
            current = read_binding(role, manifest["roles"][role], previous.get(role))
            # Never forward a saved key to a different host. Moving an endpoint requires an explicit new key.
            if approved_endpoint(role, row["endpoint"]) != current[0]:
                raise ValueError("Changing an Arr URL requires re-entering its API key.")
            key = current[-1]
        candidate[role] = {**row, "key": key}
    return candidate, read_manifest_bindings(manifest, overrides=candidate)


def validate_candidate(manifest, request):
    candidate, bindings = resolve_candidate(manifest, requested_roles(manifest, request))
    for role in request["roles"]:
        endpoint, _, root, local, marker, key = bindings[role]
        verify_remote(role, root, marker, local, key, endpoint)
    return candidate


def verify_edit_revision(state_dir, request):
    if not isinstance(request, dict) or request.get("version") != 2:
        raise ValueError("Unsupported Arr settings request version.")
    expected = request.get("expectedRevision")
    if expected is not None and not (isinstance(expected, str) and REVISION.fullmatch(expected)):
        raise ValueError("Invalid previous Arr settings revision.")
    try:
        row = read_document(state_dir / "arr-settings-result.json")
        current = row.get("revision") if isinstance(row, dict) else None
    except FileNotFoundError:
        row = None
        current = None
    if expected != current:
        raise ValueError("Arr settings changed while this edit was waiting.")
    return row


def request_revision(request):
    value = request.get("revision") if isinstance(request, dict) else None
    return value if isinstance(value, str) and REVISION.fullmatch(value) else None


class InventoryConflict(ValueError):
    """The old inventory cannot be reused for this verified pair."""


def stage_edit(state_dir, manifest_path, request):
    from arr_inventory import inventory_change

    last = verify_edit_revision(state_dir, request)
    try:
        manifest = load_manifest(manifest_path)
    except FileNotFoundError:
        if not isinstance(request, dict) or request.get("roles") != {}:
            raise
        manifest = {"version": 1, "roles": {}}
    candidate = validate_candidate(manifest, request)
    try:
        previous = read_manifest_bindings(manifest)
    except OSError, ValueError, RuntimeError:
        previous = {}
    verified = read_manifest_bindings(manifest, overrides=candidate)
    changes = inventory_change(state_dir / "companion-inventory.sqlite", request["kind"], previous, verified)
    if "fresh" in changes:
        proof = manifest_pin(changes["fresh"])
        if not (
            request.get("resetInventory") is True
            and request.get("expectedRevision")
            and last.get("result") == "rejected"
            and last.get("inventoryConflict") == request["kind"]
            and last.get("inventoryProof") == proof
        ):
            raise InventoryConflict(proof)
    return {
        "revision": request_revision(request),
        "active": {"version": 1, "manifestPin": manifest_pin(manifest), "roles": candidate},
        **changes,
    }


def finish_edit(root, state_dir, manifest_path, edit):
    from arr_inventory import apply_inventory_rebinds, publish_connections
    from companion_search import refresh_imports

    # Suspend old handoffs before switching bindings. The edit journal survives
    # interruption at any write and publish_connections restores matching scopes.
    refresh_imports({})
    atomic_json(root / "active.json", edit["active"])
    apply_inventory_rebinds(state_dir / "companion-inventory.sqlite", edit["rebinds"], edit.get("fresh"))
    publish_connections(state_dir, manifest_path)
    atomic_json(state_dir / "arr-settings-result.json", {"revision": edit["revision"], "result": "applied"})


def claim_edit(root, intake, state_dir):
    claimed = root / "checking.json"
    source = intake / "handoff.json"
    if not claimed.exists():
        try:
            if not source.exists():
                os.rename(intake / "pending.json", source)
            age = time.time() - source.lstat().st_mtime
            submitted = read_document(source)
            if age >= 120:
                atomic_json(
                    state_dir / "arr-settings-result.json",
                    {"revision": request_revision(submitted), "result": "rejected"},
                )
                source.unlink(missing_ok=True)
                return None
        except FileNotFoundError:
            return None
        except ValueError:
            submitted = {}
        atomic_json(claimed, {"request": submitted})
    request = read_document(claimed)["request"]
    revision = request_revision(request)
    atomic_json(state_dir / "arr-settings-pending.json", {"revision": revision})
    source.unlink(missing_ok=True)
    return {"request": request}


def expire_abandoned_submissions(intake):
    # A web process killed after publishing a hard link can leave its private
    # temporary submission behind. Never touch newer or unrelated files.
    now = time.time()
    with os.scandir(intake) as entries:
        for entry in islice(entries, 128):
            if not PARTIAL.fullmatch(entry.name):
                continue
            try:
                info = entry.stat(follow_symlinks=False)
                if stat.S_ISREG(info.st_mode) and now - info.st_mtime > (45 if entry.name.startswith("test.") else 300):
                    Path(entry.path).unlink()
            except FileNotFoundError:
                pass


def process_settings(state_dir, manifest_path=MANIFEST):
    root = settings_root()
    intake = controller_root("HEARALONG_ARR_SETTINGS_DIR")
    if intake is None:
        return False
    if root is None:
        raise ValueError("The Arr intake requires a controller-only active settings mount.")
    atomic_json(
        state_dir / "arr-settings-heartbeat.json",
        {"version": 1, "timestamp": int(time.time() * 1000), "connectionTest": True},
    )
    expire_abandoned_submissions(intake)
    journal = root / "prepared.json"
    claim = claim_edit(root, intake, state_dir)
    if claim is None:
        from arr_connection_test import process_test

        process_test(intake, state_dir, manifest_path)
        return False
    request = claim["request"]
    revision = request_revision(request)
    if not revision or not completed_edit(state_dir, revision):
        try:
            edit = read_document(journal)
        except FileNotFoundError:
            try:
                edit = stage_edit(state_dir, manifest_path, request)
            except InventoryConflict as error:
                atomic_json(
                    state_dir / "arr-settings-result.json",
                    {
                        "revision": revision,
                        "result": "rejected",
                        "inventoryConflict": request["kind"],
                        "inventoryProof": str(error),
                    },
                )
                edit = None
            except KeyError, OSError, ValueError, RuntimeError:
                atomic_json(state_dir / "arr-settings-result.json", {"revision": revision, "result": "rejected"})
                edit = None
            if edit is not None:
                atomic_json(journal, edit)
        if edit is not None:
            if edit["revision"] != revision:
                raise ValueError("The Arr settings journal does not match the pending edit.")
            finish_edit(root, state_dir, manifest_path, edit)
    journal.unlink(missing_ok=True)
    (root / "checking.json").unlink(missing_ok=True)
    (state_dir / "arr-settings-pending.json").unlink(missing_ok=True)
    return True


def completed_edit(state_dir, revision):
    try:
        row = read_document(state_dir / "arr-settings-result.json")
        return (
            isinstance(row, dict) and row.get("revision") == revision and row.get("result") in ("applied", "rejected")
        )
    except FileNotFoundError:
        return False
