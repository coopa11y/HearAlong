"""Small Servarr adapter used by the optional companion search controller."""

from __future__ import annotations

import json
import os
from pathlib import Path
import re
import xml.etree.ElementTree as ET
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener



ARRS = {
    "primary_radarr": (os.environ.get("PRIMARY_RADARR_URL", "http://radarr:7878").rstrip("/"), "/secrets/primary-radarr.xml"),
    "ad_radarr": (os.environ.get("COMPANION_RADARR_URL", os.environ.get("AD_RADARR_URL", "http://radarr-ad:7878")).rstrip("/"), "/secrets/ad-radarr.xml"),
    "primary_sonarr": (os.environ.get("PRIMARY_SONARR_URL", "http://sonarr:8989").rstrip("/"), "/secrets/primary-sonarr.xml"),
    "ad_sonarr": (os.environ.get("COMPANION_SONARR_URL", os.environ.get("AD_SONARR_URL", "http://sonarr-ad:8989")).rstrip("/"), "/secrets/ad-sonarr.xml"),
}


class NoArrRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise HTTPError(req.full_url, code, "Arr redirects are not allowed", headers, fp)


ARR_OPENER = build_opener(ProxyHandler({}), NoArrRedirects())
def check_arr_write() -> None:
    # No environment option enables destructive Arr automation in this release.
    # A later implementation must bind installation and storage identities.
    raise RuntimeError("Arr mutations are unavailable; the controller is read-only.")

class ArrApiError(RuntimeError):
    def __init__(self, instance: str, path: str, method: str, status: int):
        super().__init__(f"{method} {instance}/{path} failed with HTTP {status}")
        self.status = status


def api_key(path: str) -> str:
    if os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1":
        filename = Path(os.environ.get("HEARALONG_ARR_SECRET_DIR", "/secrets")) / (Path(path).stem + ".key")
        with filename.open(encoding="ascii") as handle:
            value = handle.read(257).strip()
        if not 16 <= len(value) <= 128 or not value.isalnum():
            raise RuntimeError("The configured Arr key file is invalid.")
    else:
        value = ET.parse(path).getroot().findtext("ApiKey")
    if not value:
        raise RuntimeError(f"No API key exists in {path}")
    return value


def endpoint_address(base: str) -> tuple[str, str]:
    address = urlsplit(base)
    if (address.scheme not in {"http", "https"} or not address.hostname or "@" in address.netloc
            or address.query or address.fragment or any(ord(c) <= 32 or c == "\\" for c in base)
            or not re.fullmatch(r"(?:/[A-Za-z0-9_-]+)*", address.path)):
        raise ValueError("Invalid Arr endpoint.")
    port = address.port or (443 if address.scheme == "https" else 80)
    host = address.hostname.rstrip(".")
    if ":" in host:
        host = f"[{host}]"
    return f"{address.scheme}://{host}:{port}", address.path


def api(instance: str, path: str, method: str = "GET", body: object | None = None,
        query: dict[str, object] | None = None, *, timeout: int = 60, credential: str | None = None) -> object:
    if method != "GET":
        check_arr_write()
    base, key_path = ARRS[instance]
    return _request_api(instance, base, path, method, body, query, timeout=timeout,
                        credential=credential, key_path=key_path)


SEARCH_CONTRACTS = {"ad_radarr": ("MoviesSearch", "movieIds"), "ad_sonarr": ("EpisodeSearch", "episodeIds")}


def companion_search_enabled():
    return (os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1"
            and os.environ.get("HEARALONG_COMPANION_SEARCH") == "1")


def _request_api(instance, base, path, method, body=None, query=None, *, timeout=60, credential=None, key_path=None):
    if method != "GET":
        name, field = SEARCH_CONTRACTS.get(instance, (None, None))
        if not (companion_search_enabled() and credential and name and method == "POST" and path == "command"
                and query is None and isinstance(body, dict) and set(body) == {"name", field}
                and body["name"] == name and isinstance(body[field], list) and len(body[field]) == 1
                and type(body[field][0]) is int and 0 < body[field][0] <= 2147483647):
            check_arr_write()
        if endpoint_address(base) != endpoint_address(ARRS[instance][0]):
            check_arr_write()
    origin, subpath = endpoint_address(base)
    trusted_http = {value.strip() for value in os.environ.get("HEARALONG_TRUSTED_HTTP_ARR_ORIGINS", "").split(",")}
    if origin.startswith("http:") and origin not in trusted_http:
        raise RuntimeError("Arr credentials require HTTPS or an explicitly trusted HTTP origin (host and port).")
    base = origin + subpath
    url = f"{base}/api/v3/{path.lstrip('/')}"
    if query:
        url = f"{url}?{urlencode(query)}"
    data = json.dumps(body).encode() if body is not None else None
    request = Request(url, data=data, method=method,
                      headers={"X-Api-Key": credential if credential is not None else api_key(key_path),
                               "Content-Type": "application/json"})
    try:
        with ARR_OPENER.open(request, timeout=timeout) as response:
            payload = response.read(8 * 1024 * 1024 + 1)
            if len(payload) > 8 * 1024 * 1024:
                raise RuntimeError("Arr returned an oversized response.")
            return json.loads(payload) if payload else None
    except HTTPError as error:
        status = error.code
        error.close()
        raise ArrApiError(instance, path, method, status) from None
