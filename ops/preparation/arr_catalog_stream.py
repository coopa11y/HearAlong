"""Read unpaged Servarr title arrays without keeping covers, descriptions or release metadata."""

import codecs
import json
import re
import time
from http.client import HTTPException
from sys import getsizeof

CHUNK = 64 * 1024
MAX_RESPONSE_BYTES = 512 * 1024 * 1024
MAX_TITLE_BYTES = 512 * 1024
MAX_TITLES = 50_000
# The controller holds primary and companion catalogs simultaneously. Reserve
# the rest of its 256 MiB budget for the runtime, indexes, journal and batches.
MAX_RETAINED_BYTES = 40 * 1024 * 1024
SPACE = re.compile(r"[ \t\r\n]*")
COMMON = ("id", "title", "year", "path", "monitored", "qualityProfileId")
FIELDS = {
    "movie": COMMON + ("tmdbId", "hasFile"),
    "series": COMMON + ("tvdbId", "seriesType", "seasonFolder", "seasonType", "monitorNewItems"),
}


def _unique_keys(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate field in Arr catalog.")
    return result


def _non_json_number(_):
    raise ValueError("Invalid number in Arr catalog.")


def _chunks(response):
    expected = getattr(response, "length", None)
    if getattr(response, "status", 200) != 200 or (expected is not None and expected > MAX_RESPONSE_BYTES):
        raise ValueError("Incomplete or oversized Arr catalog response.")
    decode = codecs.getincrementaldecoder("utf-8-sig")().decode
    deadline = time.monotonic() + 60
    total = 0
    while True:
        block = response.read(min(CHUNK, MAX_RESPONSE_BYTES - total + 1))
        total += len(block)
        if total > MAX_RESPONSE_BYTES or time.monotonic() > deadline:
            raise ValueError("Arr catalog exceeded the response budget.")
        yield decode(block, final=not block)
        if not block:
            if expected is not None and total != expected:
                raise ValueError("Truncated Arr catalog response.")
            return


def _objects(response):
    """Frame the top-level array only. The standard decoder handles each object."""
    decoder = json.JSONDecoder(object_pairs_hook=_unique_keys, parse_constant=_non_json_number)
    state, text = "start", ""
    for chunk in _chunks(response):
        text += chunk
        pos = 0
        while (pos := SPACE.match(text, pos).end()) < len(text):
            token = text[pos]
            if state == "start" and token == "[":
                state = "first"
            elif state in ("first", "separator") and token == "]":
                state = "done"
            elif state == "separator" and token == ",":
                state = "next"
            elif state in ("first", "next") and token == "{":
                try:
                    row, end = decoder.raw_decode(text, pos)
                except json.JSONDecodeError:
                    # The chunk can end anywhere, including inside an escape.
                    if len(text) - pos > MAX_TITLE_BYTES:
                        raise ValueError("Oversized Arr catalog entry.") from None
                    break
                if len(text[pos:end].encode()) > MAX_TITLE_BYTES:
                    raise ValueError("Oversized Arr catalog entry.")
                yield row
                state, pos = "separator", end
                continue
            else:
                raise ValueError("Malformed Arr catalog array.")
            pos += 1
        text = text[pos:]
    if state != "done" or text:
        raise ValueError("Incomplete Arr catalog array.")


def _fields(row, names):
    match row:
        case dict():
            values = {key: row[key] for key in names if key in row}
        case _:
            raise ValueError("Expected a catalog object.")
    if any(value is not None and type(value) not in (bool, str, int) for value in values.values()):
        raise ValueError("Invalid catalog field type.")
    return values


def _project(row, kind):
    result = _fields(row, FIELDS[kind])
    # The optional library link planner uses these paths and the episode count.
    if kind == "movie" and row.get("movieFile") is not None:
        result["movieFile"] = _fields(row["movieFile"], ("path", "relativePath"))
    if kind == "series":
        if row.get("statistics") is not None:
            result["statistics"] = _fields(row["statistics"], ("episodeFileCount",))
        if "seasons" in row:
            if not isinstance(row["seasons"], list):
                raise ValueError("Invalid series seasons.")
            result["seasons"] = [_fields(s, ("seasonNumber", "monitored")) for s in row["seasons"]]
    return result


def _size(value):
    # Projected keys are shared constants; count the containers and values.
    size = getsizeof(value)
    if isinstance(value, dict):
        size += sum(map(_size, value.values()))
    elif isinstance(value, list):
        size += sum(map(_size, value))
    return size


def read_titles(response, kind):
    """Return only complete catalogs. No partial results can authorize writes."""
    titles, retained = [], 0
    try:
        for row in _objects(response):
            title = _project(row, kind)
            retained += _size(title)
            if len(titles) >= MAX_TITLES or retained > MAX_RETAINED_BYTES:
                raise ValueError("Arr catalog exceeds the title storage budget.")
            titles.append(title)
    except (HTTPException, RecursionError) as error:
        raise ValueError("Incomplete or malformed Arr catalog response.") from error
    return titles
