"""Track selection is separate from alignment and its acceptance thresholds."""

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path

from preparation_errors import PreparationError


@dataclass(frozen=True)
class Track:
    language: str = "eng"
    kind: str = "description"

    @property
    def title(self) -> str:
        label = LANGUAGES.get(self.language, (self.language.upper(), ()))[0]
        return f"{label} {'Audio Description' if self.kind == 'description' else 'Companion Audio'}"


LANGUAGES = {
    "eng": ("English", ("en",)),
    "spa": ("Spanish", ("es",)),
    "fra": ("French", ("fr", "fre")),
    "deu": ("German", ("de", "ger")),
    "ita": ("Italian", ("it",)),
    "por": ("Portuguese", ("pt",)),
    "jpn": ("Japanese", ("ja",)),
    "kor": ("Korean", ("ko",)),
    "zho": ("Chinese", ("zh", "chi")),
    "ara": ("Arabic", ("ar",)),
    "hin": ("Hindi", ("hi",)),
    "nld": ("Dutch", ("nl", "dut")),
    "rus": ("Russian", ("ru",)),
    "pol": ("Polish", ("pl",)),
}


def read_shared_contract(filename: str) -> dict:
    path = Path(__file__).with_name(filename)
    if not path.is_file():
        path = Path(__file__).resolve().parents[2] / "packages/shared/src" / filename
    return json.loads(path.read_text(encoding="utf8"))


DESCRIPTION = re.compile(read_shared_contract("track-markers.json")["descriptionPattern"], re.ASCII)
CLDR_ALIASES = read_shared_contract("language-aliases.json")


def canonical_language(value: str) -> str:
    base = value.strip().lower().replace("_", "-").split("-", 1)[0]
    return CLDR_ALIASES.get(base, base)


def read_preparation_policy(path: Path) -> tuple[float, Track] | None:
    try:
        with path.open("rb") as handle:
            payload = handle.read(65_537)
    except FileNotFoundError:
        return None
    if len(payload) > 65_536:
        raise PreparationError("The preparation policy is too large.")
    document = json.loads(payload)
    if not isinstance(document, dict) or document.get("version") != 2:
        raise PreparationError("The preparation policy version is unsupported.")
    preparation = document.get("preparation")
    track = preparation.get("track") if isinstance(preparation, dict) else None
    if not isinstance(track, dict) or set(track) != {"language", "kind"}:
        raise PreparationError("The preparation track policy is missing or invalid.")
    language, kind = track["language"], track["kind"]
    if (
        not isinstance(language, str)
        or not re.fullmatch("[a-z]{3}", language)
        or language == "und"
        or kind not in ("description", "standard")
    ):
        raise PreparationError("The preparation language or track type is invalid.")
    confidence = preparation.get("minimumConfidence")
    if type(confidence) not in (float, int) or not 0.7 <= confidence <= 1:
        raise PreparationError("Invalid preparation confidence.")
    return float(confidence), Track(language, kind)


def requested_track() -> Track:
    path = Path(os.environ.get("HEARALONG_WORKER_POLICY_FILE", "/worker-policy/policy.json"))
    policy = read_preparation_policy(path)
    return policy[1] if policy else Track()


def select_track(details: dict, selection: Track) -> dict:
    label, aliases = LANGUAGES.get(selection.language, (selection.language, ()))
    languages = {canonical_language(tag) for tag in (selection.language, label.lower(), *aliases)}
    matches = []
    for stream in details.get("streams", []):
        if stream.get("codec_type") != "audio":
            continue
        tags = stream.get("tags", {})
        language = canonical_language(str(tags.get("language", "")))
        flags = stream.get("disposition", {})
        title = str(tags.get("title", ""))
        described = flags.get("visual_impaired") == 1 or bool(DESCRIPTION.search(title.lower()))
        if language not in languages or described != (selection.kind == "description"):
            continue
        if selection.kind == "standard" and (
            flags.get("comment") == 1 or re.search(r"\bcommentary\b", title, re.IGNORECASE)
        ):
            continue
        matches.append(stream)
    if matches:
        return max(matches, key=lambda stream: stream.get("disposition", {}).get("default") == 1)
    if selection == Track():
        raise PreparationError("No explicitly marked English audio-description stream was found.")
    raise PreparationError(f"No matching {selection.title} stream was found.")
