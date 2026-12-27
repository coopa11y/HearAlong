"""Create or reuse HearAlong's Emby API key with an explicitly supplied credential."""

import json
import os
import re
import sys
import tempfile
from http.client import HTTPException
from pathlib import Path
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def run(emby_url: str, administrator_token: str, output: Path) -> None:
    base = emby_url.rstrip("/")
    parsed = urlsplit(base)
    loopback = parsed.hostname in {"localhost", "127.0.0.1", "::1"}
    if (
        (parsed.scheme != "https" and not (loopback and parsed.scheme == "http"))
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
        or any(character.isspace() for character in base)
    ):
        raise ValueError("Use HTTPS or isolated loopback HTTP, without URL credentials.")
    if not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", administrator_token):
        raise ValueError("Supply an explicitly provisioned Emby maintenance token through private standard input.")
    output.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
    parent = output.parent.stat()
    if (
        output.is_symlink()
        or output.absolute().parent != output.parent.resolve()
        or (hasattr(os, "geteuid") and (parent.st_uid != os.geteuid() or parent.st_mode & 0o022))
    ):
        raise RuntimeError("Use an operator-owned output directory that is not writable by others.")
    opener = build_opener(NoRedirects())

    def request(path: str, method: str = "GET"):
        call = Request(
            f"{base}/emby{path}",
            method=method,
            headers={"X-Emby-Token": administrator_token, "Accept": "application/json"},
        )
        with opener.open(call, timeout=20) as response:
            body = response.read(1_048_577)
            if len(body) > 1_048_576:
                raise RuntimeError("Emby returned an oversized response.")
            return json.loads(body) if body else None

    def find_key():
        keys = request("/Auth/Keys")
        items = keys.get("Items", []) if isinstance(keys, dict) else keys
        match items:
            case list():
                matches = [
                    item
                    for item in items
                    if isinstance(item, dict)
                    and str(item.get("AppName") or item.get("App") or "").casefold() == "hearalong"
                ]
            case _:
                raise RuntimeError("Emby returned an invalid key list.")
        if len(matches) > 1:
            raise RuntimeError("More than one HearAlong key exists. Resolve that in Emby before retrying.")
        return matches[0] if matches else None

    existing = find_key()
    if existing is None:
        request("/Auth/Keys?" + urlencode({"App": "HearAlong"}), "POST")
        existing = find_key()
    api_key = (existing or {}).get("AccessToken")
    if not isinstance(api_key, str) or not re.fullmatch(r"[A-Za-z0-9_-]{16,256}", api_key):
        raise RuntimeError("Emby did not return a valid HearAlong API key.")
    descriptor, temporary = tempfile.mkstemp(prefix=".hearalong-key-", dir=output.parent)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(
                f"EMBY_URL={base}\nEMBY_API_KEY={api_key}\nPLAYBACK_DEVICE_PATTERN=.*\nPORT=3000\nHOST=0.0.0.0\n"
            )
        os.replace(temporary, output)
    finally:
        Path(temporary).unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        token = sys.stdin.readline(258).rstrip("\r\n")
        run(os.environ.get("EMBY_URL", ""), token, Path(os.environ.get("HEARALONG_ENV", "/out/hearalong.env")))
        print("HearAlong Emby credentials created successfully.")
    except OSError, RuntimeError, ValueError, HTTPException, OverflowError:
        # Never echo a provider exception that could include credential material.
        raise SystemExit(
            "Could not provision the HearAlong API key. Check the explicit maintenance credential, "
            "fixed Emby URL, and private output path."
        ) from None
