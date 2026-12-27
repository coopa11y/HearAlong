"""Exercise read-only inventory against disposable Servarr responses and a file-backed journal."""

import json
import os
import sqlite3
import time
import tracemalloc
import unittest
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, wait
from contextlib import closing
from io import BytesIO
from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import arr_catalog
import arr_inventory as inventory
import arr_topology
from arr_catalog_stream import read_titles
from arr_client import ArrApiError
from test_mappings import TEST_MAPPINGS

os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)
import ui_search_requests as ui


class SweepTests(unittest.TestCase):
    def setUp(self):
        root = Path(self.enterContext(TemporaryDirectory())).resolve()
        self.path = root / "inventory.sqlite"
        self.now = 10000
        self.requests, self.bytes = Counter(), 0
        self.bindings, self.cache = {}, {}
        self.movie_count, self.series_count = 3, 1
        self.moved, self.limited, self.omit = False, False, False
        self.ambiguous = set()
        for n, role in enumerate(("primary_radarr", "ad_radarr", "primary_sonarr", "ad_sonarr")):
            local = root / role
            marker = f"hearalong-identity-{n:032x}"
            (local / marker).mkdir(parents=True)
            self.bindings[role] = (role, "digest", "/media", local, marker, "fixture")
        self.enterContext(patch.object(inventory, "load_manifest", return_value={}))
        self.enterContext(patch.object(inventory, "read_manifest_bindings", new=lambda _: self.bindings))
        self.enterContext(patch.object(arr_catalog, "_request_api", new=self.request))
        self.enterContext(patch.object(arr_topology, "_request_api", new=self.request))
        self.enterContext(patch.object(time, "time", new=lambda: self.now))
        self.enterContext(patch.object(time, "monotonic", new=lambda: self.now))

    def titles(self, role, kind):
        movie = kind == "movie"
        count = self.movie_count if movie else self.series_count
        primary = role.startswith("primary")
        for key in range(1, count + 1):
            if self.omit and key == 1 and primary:
                continue
            moved = self.moved and key == 2 and role == "primary_radarr"
            yield {
                "id": key,
                "tmdbId" if movie else "tvdbId": key,
                "title": f"Title {key}",
                "path": f"/outside/{key}" if moved else f"/media/{key}",
                "monitored": True,
                "hasFile": None if (role, key) in self.ambiguous else primary,
            }

    def request(self, role, endpoint, resource, method, *, query=None, **_kwargs):
        self.assertEqual(method, "GET")
        self.requests[resource] += 1
        if self.limited and role.endswith("radarr"):
            raise ArrApiError(role, resource, method, 429)
        if resource in ("movie", "series"):
            data = list(self.titles(role, resource))
        elif resource == "episode":
            data = [
                {
                    "seriesId": query["seriesId"],
                    "seasonNumber": 1,
                    "episodeNumber": 1,
                    "episodeFileId": 1 if role.startswith("primary") else 0,
                    "monitored": True,
                }
            ]
        elif resource == "rootfolder":
            data = [{"path": "/media", "accessible": True}]
        elif resource == "system/status":
            data = {"appName": role.split("_")[1], "version": "4.0.0"}
        else:
            self.assertEqual(resource, "filesystem")
            marker = self.bindings[role][4]
            data = {"directories": [{"name": marker, "path": "/media/" + marker}]}
        payload = json.dumps(data).encode()
        self.bytes += len(payload)
        if resource in ("movie", "series"):
            return read_titles(BytesIO(payload), resource)
        return data

    def scan(self, continuing=False):
        self.now += 5
        return inventory.run_inventory(
            ongoing=True, backfill=True, path=self.path, continuing=continuing, cache=self.cache
        )

    def query(self, sql):
        with closing(inventory.open_inventory(self.path, read_only=True)) as db:
            return db.execute(sql).fetchall()

    def test_path_hold_preserves_older_rows_and_rate_limit_isolated_per_pair(self):
        self.scan()
        self.movie_count = 4
        self.moved, self.omit = True, True
        result = self.scan()
        self.assertEqual(result["inventory_movie_held"], 1)
        self.assertEqual(result["inventory_movie_pass_complete"], 0)
        self.assertEqual(result["inventory_series_pass_complete"], 1)
        self.assertEqual(
            self.query("SELECT identity,state FROM inventory WHERE kind='movie' ORDER BY identity"),
            [("tmdb:1", "missing"), ("tmdb:2", "invalid-path"), ("tmdb:3", "missing"), ("tmdb:4", "missing")],
        )
        self.assertEqual(
            self.query("SELECT state,example FROM inventory_progress WHERE kind='movie'"), [("invalid-path", "tmdb:2")]
        )
        self.limited = True
        result = self.scan()
        self.assertEqual(result["inventory_movie_deferred"], 1)
        self.assertEqual(result["inventory_series_pass_complete"], 1)
        self.assertEqual(self.query("SELECT state FROM inventory_progress WHERE kind='movie'"), [("rate-limited",)])
        self.limited, self.moved = False, False
        self.assertEqual(self.scan(True), {})
        self.now += 60
        self.assertEqual(self.scan(True)["inventory_movie_pass_complete"], 1)
        self.assertEqual(
            self.query("SELECT identity,state FROM inventory WHERE kind='movie' ORDER BY identity"),
            [(f"tmdb:{key}", "missing") for key in (2, 3, 4)],
        )

    def test_uncertain_file_flags_do_not_stall_later_movies_or_retire_older_rows(self):
        self.scan()
        self.omit = True
        self.movie_count = 130
        self.ambiguous = {("primary_radarr", 2), ("ad_radarr", 3)}
        self.assertEqual(self.scan()["inventory_movie_pass_complete"], 0)
        self.cache.clear()
        self.assertEqual(self.scan(True)["inventory_movie_pass_complete"], 0)
        self.assertEqual(
            self.query(
                "SELECT identity,state FROM inventory WHERE identity IN ('tmdb:1','tmdb:2','tmdb:3','tmdb:130')"
                " ORDER BY identity"
            ),
            [("tmdb:1", "missing"), ("tmdb:130", "missing"), ("tmdb:2", "unknown"), ("tmdb:3", "unknown")],
        )
        self.assertEqual(
            self.query("SELECT state,digest FROM inventory_progress WHERE kind='movie'"), [("unknown", None)]
        )
        self.assertEqual(self.query("SELECT count(*) FROM inventory_view WHERE kind='movie'"), [(0,)])
        reads = self.requests["movie"]
        self.ambiguous.clear()
        self.cache.clear()
        self.assertEqual(self.scan(True), {})
        self.now += 60
        self.assertEqual(self.scan(True)["inventory_movie_pass_complete"], 0)
        self.assertGreater(self.requests["movie"], reads)
        self.assertEqual(self.scan(True)["inventory_movie_pass_complete"], 1)
        self.assertEqual(self.query("SELECT count(*) FROM inventory WHERE kind='movie' AND state='missing'"), [(129,)])
        self.assertEqual(self.query("SELECT state FROM inventory WHERE identity='tmdb:1'"), [])

    def test_unknown_episode_file_only_holds_that_episode(self):
        catalog = arr_catalog.Catalog(self.bindings, "series")
        ready = {"monitored": True, "episodeFileId": 1}
        invalid = {**ready, "episodeFileId": None}
        missing = {**ready, "episodeFileId": 0}
        left = {(1, 1): invalid, (1, 2): ready, (1, 3): ready}
        right = {(1, 1): missing, (1, 2): invalid, (1, 3): missing}
        with patch.object(catalog, "episodes", side_effect=[left, right]):
            states = [state for _, state, _ in catalog.observed_media(1, ready, ready)]
        self.assertEqual(states, ["unknown", "unknown", "missing"])

    def test_edit_mid_pass_keeps_previous_rows_until_next_stable_snapshot(self):
        self.scan()
        self.series_count = 12
        self.omit = True
        self.scan()
        self.series_count = 15
        self.assertEqual(self.scan(True)["inventory_series_pass_complete"], 0)
        self.assertEqual(self.query("SELECT state FROM inventory_progress WHERE kind='series'"), [("changed",)])
        self.assertEqual(self.query("SELECT count(*) FROM inventory WHERE identity='tvdb:1:1:1'"), [(1,)])
        self.scan()
        self.assertEqual(self.scan(True)["inventory_series_pass_complete"], 1)
        self.assertEqual(self.query("SELECT count(*) FROM inventory WHERE identity='tvdb:1:1:1'"), [(0,)])

    def complete_sweep(self):
        for step in range(125):
            if step == 50:
                self.cache.clear()  # Every slice also opens a fresh SQLite connection.
            self.scan(step != 0)

    def measure_heartbeat(self):
        # Probe the actual request database while the background lane is busy.
        # Use wall-clock gaps, not the synthetic five-second inventory clock.
        pulses = []
        with closing(sqlite3.connect(self.path.with_name("requests.sqlite"))) as db, ThreadPoolExecutor(1) as lane:
            ui.schema(db)

            def pulse():
                now = int(time.perf_counter())
                self.assertIsNone(ui.claim(db, now, {"movie": "a" * 64, "episode": "b" * 64}))
                self.assertEqual(ui.meta(db, "heartbeat"), now)
                pulses.append(time.perf_counter())

            pulse()
            sweep = lane.submit(self.complete_sweep)
            while not sweep.done():
                wait([sweep], timeout=0.05)
                pulse()
            sweep.result()
            pulse()
        return len(pulses), max(b - a for a, b in pairwise(pulses))

    def test_thousand_series_and_ten_thousand_movies_restart_without_refetch_per_slice(self):
        self.movie_count, self.series_count = 10000, 1000
        before, started = self.now, time.perf_counter()
        tracing = tracemalloc.is_tracing()
        if not tracing:
            tracemalloc.start()
        try:
            pulses, gap = self.measure_heartbeat()
            peak = tracemalloc.get_traced_memory()[1]
        finally:
            if not tracing:
                tracemalloc.stop()
        print(
            "Inventory fixture:",
            json.dumps(
                {
                    "movies": self.movie_count,
                    "series": self.series_count,
                    "heartbeatProbes": pulses,
                    "maxHeartbeatGapSeconds": round(gap, 4),
                    "requests": self.requests,
                    "responseBytes": self.bytes,
                    "simulatedSeconds": self.now - before,
                    "wallSeconds": round(time.perf_counter() - started, 3),
                    "peakPythonBytes": peak,
                }
            ),
        )
        self.assertGreater(pulses, 2)
        self.assertLess(gap, 120)
        self.assertEqual(self.requests["movie"], 4)
        self.assertEqual(self.requests["series"], 4)
        self.assertEqual(self.requests["episode"], 2000)
        self.assertLess(sum(self.requests.values()), 2200)
        self.assertEqual(
            self.query("SELECT kind,checked,state FROM inventory_progress ORDER BY kind"),
            [("movie", 10000, "complete"), ("series", 1000, "complete")],
        )
        self.assertEqual(self.query("SELECT count(*) FROM inventory WHERE state='missing'"), [(11000,)])
        self.assertEqual(self.query("SELECT count(*) FROM inventory_view"), [(0,)])
        self.assertEqual(self.scan(True), {})
