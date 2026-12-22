"""Poll host-owner plugin decisions; publish an isolated, versioned heartbeat."""

import json
import os
import stat
import threading
import time
from contextlib import contextmanager
from functools import cache
from pathlib import Path

from path_safety import atomic_write, open_parent

POLICY_LIMIT = 4096
PLUGIN_IDS = {"preparation": "hearalong.preparation", "arr": "hearalong.arr"}


def reject_non_json_number(value: str):
    raise ValueError(f"Nonstandard JSON number: {value}")


@cache
def policy_validator():
    from jsonschema import Draft7Validator

    schema = Path(__file__).with_name("plugin-policy.schema.json")
    if not schema.is_file():
        schema = Path(__file__).resolve().parents[2] / "packages/shared/src/plugin-policy.schema.json"
    contract = json.loads(schema.read_text(encoding="utf-8"))
    Draft7Validator.check_schema(contract)
    return Draft7Validator(contract)


def read_plugin_policy(filename: str) -> tuple[str, dict[str, bool]] | None:
    try:
        path = Path(filename)
        with open_parent(path) as parent:
            if parent is None and path.is_symlink():
                return None
            flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0)
            descriptor = os.open(path.name if parent is not None else path, flags, dir_fd=parent)
            with os.fdopen(descriptor, "rb") as handle:
                if not stat.S_ISREG(os.fstat(handle.fileno()).st_mode):
                    return None
                raw = handle.read(POLICY_LIMIT + 1)
        if len(raw) > POLICY_LIMIT:
            return None
        policy = json.loads(raw.decode("utf-8"), parse_constant=reject_non_json_number)
        if policy_validator().is_valid(policy):
            return policy["installationId"], {role: policy["enabled"][role] for role in PLUGIN_IDS}
    except OSError, ValueError, RecursionError:
        pass
    return None


def plugin_enabled(capability: str) -> bool:
    filename = os.environ.get("HEARALONG_PLUGIN_POLICY_PATH")
    if not filename:
        return True  # Deployments using the earlier Compose file manage plugins at the host.
    policy = read_plugin_policy(filename)
    return policy is not None and policy[1].get(capability) is True


@contextmanager
def plugin_heartbeat(root: Path, capability: str):
    name = PLUGIN_IDS[capability]
    done = threading.Event()

    def pulse():
        while not done.is_set():
            try:
                filename = os.environ.get("HEARALONG_PLUGIN_POLICY_PATH")
                policy = read_plugin_policy(filename) if filename else None
                policy_mode = "compose" if not filename else ("managed" if policy else "unavailable")
                payload = {
                    "version": 1,
                    "capability": capability,
                    "id": name,
                    "timestamp": int(time.time() * 1000),
                    "policyMode": policy_mode,
                    "installationId": policy[0] if policy else None,
                }
                # This non-secret status must be readable by the app even when the
                # preparation role has a different media-share UID and GID.
                atomic_write(
                    root / "plugin-heartbeat.json",
                    "w",
                    lambda handle, snapshot=payload: json.dump(snapshot, handle),
                    permissions=0o644,
                )
            except OSError:
                # Status expires if its directory is unavailable; it cannot enable any action.
                pass
            done.wait(5)

    thread = threading.Thread(target=pulse, daemon=True, name="plugin-heartbeat")
    thread.start()
    try:
        yield
    finally:
        done.set()
        thread.join(timeout=1)
