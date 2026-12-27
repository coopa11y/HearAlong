"""Read-only Arr connection tests. No active settings or inventory writes."""

import os
import time

from aligned_artifacts import atomic_json
from arr_client import ArrApiError
from arr_settings import candidate_roles, read_document, request_revision, resolve_candidate
from arr_topology import load_manifest, verify_remote


def claim_test(intake):
    claimed = intake / "test-handoff.json"
    try:
        if not claimed.exists():
            os.rename(intake / "test.json", claimed)
    except FileNotFoundError:
        return None
    try:
        return read_document(claimed) if time.time() - claimed.lstat().st_mtime < 45 else None
    except FileNotFoundError, ValueError:
        return None
    finally:
        # Draft keys exist only in the transient intake and controller memory.
        claimed.unlink(missing_ok=True)


def check_pair(manifest_path, kind, roles):
    try:
        manifest = load_manifest(manifest_path)
        _, bindings = resolve_candidate(manifest, candidate_roles(manifest, kind, roles))
    except KeyError, OSError, ValueError, RuntimeError:
        return dict.fromkeys(roles, "configuration")

    statuses = {}
    for role in roles:
        try:
            endpoint, _, root, local, marker, key = bindings[role]
            verify_remote(role, root, marker, local, key, endpoint)
            statuses[role] = "passed"
        except ArrApiError as error:
            statuses[role] = "authentication" if error.status in (401, 403) else "unavailable"
        except ValueError:
            statuses[role] = "configuration"
        except OSError, RuntimeError:
            statuses[role] = "unavailable"
    return statuses


def process_test(intake, state_dir, manifest_path):
    request = claim_test(intake)
    revision = request_revision(request)
    if not revision or set(request) != {"version", "revision", "kind", "roles"} or request["version"] != 1:
        return
    kind, roles = request["kind"], request["roles"]
    if (
        kind not in ("radarr", "sonarr")
        or not isinstance(roles, dict)
        or set(roles) != {f"primary_{kind}", f"ad_{kind}"}
    ):
        return
    statuses = check_pair(manifest_path, kind, roles)
    atomic_json(state_dir / "arr-test-result.json", {"revision": revision, "statuses": statuses})
