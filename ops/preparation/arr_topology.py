"""Operator preflight: bind Arr roles to credentials and mounted storage.

This check sends only GETs. Passing is not authorization for mutations.
"""

import json
import os
import re
import sys
from hashlib import sha256
from itertools import combinations
from pathlib import Path, PurePosixPath

from arr_client import ARRS, _request_api, api, api_key, endpoint_address

MARKER = re.compile(r"hearalong-identity-[0-9a-f]{32}")
SHA256 = re.compile(r"[0-9a-f]{64}")


def canonical_absolute(value):
    if not isinstance(value, str) or value == "/" or value.startswith("//") or not value.startswith("/"):
        raise ValueError("expected a non-root absolute POSIX path")
    path = PurePosixPath(value)
    if str(path) != value or ".." in path.parts or any(ord(c) < 32 or c == "\\" for c in value):
        raise ValueError("expected a canonical POSIX path")
    return path


def bound_directory(value):
    path = Path(canonical_absolute(value))
    if not path.is_dir() or path.resolve(strict=True) != path:
        raise ValueError("mount is missing or resolves through a link")
    return path


def filesystem_ids(path):
    info = path.stat()
    return (info.st_dev, info.st_ino)


def overlaps(left, right):
    left_id, right_id = filesystem_ids(left), filesystem_ids(right)
    return (
        left_id == right_id
        or left_id in map(filesystem_ids, right.parents)
        or right_id in map(filesystem_ids, left.parents)
    )


def unique(values):
    return len(set(values)) == len(values)


def complete_pairs(roles):
    return set(roles) <= ARRS.keys() and all(
        (f"primary_{kind}" in roles) == (f"ad_{kind}" in roles) for kind in ("radarr", "sonarr")
    )


def file_roles(roles):
    """Only complete, explicitly Settings-provisioned pairs can wait for their first edit."""
    configured = set(roles)
    for kind in ("radarr", "sonarr"):
        pair = (f"primary_{kind}", f"ad_{kind}")
        if all(isinstance(roles.get(role), dict) and roles[role].get("credentialSha256") == "0" * 64 for role in pair):
            configured.difference_update(pair)
    return configured


def approved_endpoint(role, value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Invalid Arr endpoint.")
    origin, subpath = endpoint_address(value.rstrip("/"))
    allowed = [ARRS[role][0], *os.environ.get(role.upper() + "_ALLOWED_ENDPOINTS", "").split(",")]
    if (origin, subpath) not in [endpoint_address(item.strip().rstrip("/")) for item in allowed if item.strip()]:
        raise ValueError(f"{role}: endpoint is not approved in the controller deployment.")
    return origin + subpath


def read_binding(role, binding, override=None):
    if not isinstance(binding, dict) or set(binding) != {
        "endpoint",
        "credentialSha256",
        "arrRoot",
        "localRoot",
        "marker",
    }:
        raise ValueError(f"{role}: invalid binding fields")
    digest, marker = binding["credentialSha256"], binding["marker"]
    if (
        not isinstance(digest, str)
        or not SHA256.fullmatch(digest)
        or not isinstance(marker, str)
        or not MARKER.fullmatch(marker)
    ):
        raise ValueError(f"{role}: invalid credential pin or marker")
    if override is not None:
        endpoint = approved_endpoint(role, override["endpoint"])
        key = override["key"]
        if not isinstance(key, str) or not re.fullmatch(r"[A-Za-z0-9]{16,128}", key):
            raise ValueError(f"{role}: invalid API key.")
        return (
            endpoint,
            sha256(key.encode("ascii")).hexdigest(),
            str(canonical_absolute(override["libraryRoot"])),
            bound_directory(binding["localRoot"]),
            marker,
            key,
        )
    origin, base_path = endpoint_address(ARRS[role][0])
    endpoint = origin + base_path
    if binding["endpoint"] != endpoint:
        raise ValueError(f"{role}: endpoint pin changed")
    key = api_key(ARRS[role][1])
    if sha256(key.encode("ascii")).hexdigest() != digest:
        raise ValueError(f"{role}: credential pin changed")
    return (
        endpoint,
        digest,
        str(canonical_absolute(binding["arrRoot"])),
        bound_directory(binding["localRoot"]),
        marker,
        key,
    )


def verify_remote(role, root, marker, local, key, endpoint=None):
    def read(resource, **kwargs):
        if endpoint is None:
            return api(role, resource, timeout=5, credential=key, **kwargs)
        return _request_api(role, endpoint, resource, "GET", timeout=5, credential=key, **kwargs)

    local_markers = {entry.name for entry in local.iterdir() if MARKER.fullmatch(entry.name)}
    if local_markers != {marker} or not (local / marker).is_dir() or (local / marker).is_symlink():
        raise ValueError(f"{role}: local storage marker missing, linked, or ambiguous")
    status = read("system/status")
    expected_name = role.split("_", 1)[1]
    if (
        not isinstance(status, dict)
        or str(status.get("appName")).lower() != expected_name
        or not isinstance(status.get("version"), str)
        or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,4}", status["version"])
    ):
        raise ValueError(f"{role}: wrong Arr application")
    roots = read("rootfolder")
    if (
        not isinstance(roots, list)
        or len(roots) != 1
        or not isinstance(roots[0], dict)
        or str(roots[0].get("path", "")).rstrip("/") != root
        or roots[0].get("accessible") is not True
    ):
        raise ValueError(f"{role}: expected exactly one accessible, configured Arr root")
    listing = read("filesystem", query={"path": root + "/"})
    directories = listing.get("directories") if isinstance(listing, dict) else None
    if not isinstance(directories, list) or any(not isinstance(entry, dict) for entry in directories):
        raise ValueError(f"{role}: incomplete Arr storage listing")
    markers = [entry for entry in directories if MARKER.fullmatch(str(entry.get("name", "")))]
    if len(markers) != 1 or str(markers[0].get("path", "")).rstrip("/") != f"{root}/{marker}":
        raise ValueError(f"{role}: Arr storage marker missing or ambiguous")
    return {"application": expected_name, "version": status.get("version")}


def read_manifest_bindings(manifest, *, overrides=None, use_active=True):
    if (
        not isinstance(manifest, dict)
        or set(manifest) != {"version", "roles"}
        or type(manifest["version"]) is not int
        or manifest["version"] != 1
    ):
        raise ValueError("unsupported Arr binding manifest")
    roles = manifest["roles"]
    if not isinstance(roles, dict) or not complete_pairs(roles):
        raise ValueError("Supply complete Radarr or Sonarr role pairs.")
    if overrides is None and use_active:
        from arr_settings import active_overrides

        overrides = active_overrides(manifest)
    if overrides is not None and (not complete_pairs(overrides) or not set(overrides) <= roles.keys()):
        raise ValueError("Selected Arr roles require a matching deployment storage binding.")
    selected = overrides if overrides is not None else file_roles(roles)
    bindings = {
        role: read_binding(role, config, overrides[role] if overrides is not None else None)
        for role, config in roles.items()
        if role in selected
    }
    for index in (0, 1, 4):
        if not unique([binding[index] for binding in bindings.values()]):
            raise ValueError("Arr endpoints, credential pins, and storage markers must all be distinct")
    if any(overlaps(left[3], right[3]) for left, right in combinations(bindings.values(), 2)):
        raise ValueError("Arr storage roots overlap")
    return bindings


def verify_manifest(manifest):
    bindings = read_manifest_bindings(manifest)
    if manifest["roles"] and not bindings:
        raise ValueError("Add an Arr integration in Settings before running the preflight.")
    return {
        role: verify_remote(role, root, marker, local, key, endpoint)
        for role, (endpoint, _, root, local, marker, key) in bindings.items()
    }


def load_manifest(filename):
    if os.environ.get("HEARALONG_CONTROLLER_ONLY") != "1":
        raise ValueError("run the preflight in the read-only Arr controller")
    with open(filename, "rb") as handle:
        payload = handle.read(16385)
    if len(payload) > 16384:
        raise ValueError("Arr binding manifest is too large")
    return json.loads(payload)


def main(filename):
    return verify_manifest(load_manifest(filename))


if __name__ == "__main__":
    try:
        if len(sys.argv) != 2:
            raise ValueError("usage: python arr_topology.py PRIVATE_BINDINGS.json")
        print(json.dumps(main(sys.argv[1])))
    except (OSError, ValueError, RuntimeError) as error:
        print(f"Arr preflight failed: {error}", file=sys.stderr)
        sys.exit(1)
