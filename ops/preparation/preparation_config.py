"""HearAlong preparation worker environment options."""

import os
import sys

# These names were shipped in the pre-0.17 worker or its Compose examples.
_LEGACY = {
    "MAPPINGS": "HEARALONG_ADSYNC_MAPPINGS",
    "MIN_FREE_BYTES": "HEARALONG_ADSYNC_MIN_FREE_BYTES",
    **{
        name: f"ADSYNC_{name}"
        for name in (
            "CACHE_DIR",
            "COMMAND_TIMEOUT_SECONDS",
            "CONTROL_PATH",
            "DEVICE",
            "MINIMUM_CONFIDENCE",
            "SCRATCH_DIR",
            "THREADS",
            "WORK_DIR",
        )
    },
}
_warned: set[str] = set()


def preparation_setting(name: str, default: str | None = None) -> str | None:
    current = f"HEARALONG_PREPARATION_{name}"
    if current in os.environ:
        return os.environ[current]
    legacy = _LEGACY.get(name)
    if legacy and legacy in os.environ:
        if legacy not in _warned:
            print(f"Deprecated preparation option {legacy}; rename it to {current}.", file=sys.stderr)
            _warned.add(legacy)
        return os.environ[legacy]
    return default


def minimum_confidence() -> float:
    return float(preparation_setting("MINIMUM_CONFIDENCE", "0.9"))


def engine_environment() -> dict[str, str]:
    environment = dict(os.environ)
    for name, default in (
        ("DEVICE", "cpu"),
        ("CACHE_DIR", "/state/cache"),
        ("WORK_DIR", "/work"),
        ("THREADS", None),
        ("SCRATCH_DIR", None),
    ):
        value = preparation_setting(name, default)
        if value is not None:
            environment[f"HEARALONG_PREPARATION_{name}"] = value
    return environment


if __name__ == "__main__":
    os.execvpe("hearalong-companion", ["hearalong-companion", *sys.argv[1:]], engine_environment())
