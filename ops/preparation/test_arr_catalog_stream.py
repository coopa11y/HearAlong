import json
import unittest
from http.client import IncompleteRead
from io import BytesIO
from unittest.mock import patch

import arr_catalog_stream as stream
import arr_client
from arr_catalog import Catalog


class CatalogStreamTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch("arr_catalog.verify_remote"))
        self.network = self.enterContext(patch.object(arr_client.ARR_OPENER, "open"))
        bindings = {role: ("https://arr.invalid", "", "/" + role, None, "", "fixture") for role in arr_client.ARRS}
        self.movie = Catalog(bindings, "movie")
        self.series = Catalog(bindings, "series")

    def test_large_movie_catalog_supports_sync_inventory_and_library_links(self):
        source = BytesIO()
        source.write(b"[")
        for index in range(1, 101):
            if index > 1:
                source.write(b",")
            source.write(
                json.dumps(
                    {
                        "id": index,
                        "tmdbId": index + 100,
                        "monitored": True,
                        "title": "Synthetic",
                        "year": 2026,
                        "path": f"/primary_radarr/{index}",
                        "qualityProfileId": 7,
                        "hasFile": True,
                        "movieFile": {"relativePath": "movie.mkv", "mediaInfo": {"unneeded": True}},
                        "overview": "A" * 90_000,
                    }
                ).encode()
            )
        source.write(b"]")
        self.assertGreater(source.tell(), 8 * 1024 * 1024)
        source.seek(0)
        self.network.side_effect = [source, BytesIO(b"[]")]
        titles = self.movie.titles(self.movie.primary)
        self.assertEqual(len(titles), 100)
        self.assertEqual(
            titles[200],
            {
                "id": 100,
                "tmdbId": 200,
                "monitored": True,
                "title": "Synthetic",
                "year": 2026,
                "path": "/primary_radarr/100",
                "qualityProfileId": 7,
                "hasFile": True,
                "movieFile": {"relativePath": "movie.mkv"},
            },
        )
        self.assertEqual(
            self.movie.observations(200, titles[200], None), [("tmdb:200", "title-not-added", "Synthetic (2026)")]
        )
        self.assertEqual(self.movie.titles(self.movie.companion), {})

    def test_series_round_trip_with_chunked_unicode_escapes_and_nested_fields(self):
        row = {
            "id": 8,
            "tvdbId": 42,
            "title": 'Ficción "雪" ]},\\',
            "path": "/primary_sonarr/42",
            "monitored": True,
            "seriesType": "anime",
            "seasonFolder": True,
            "monitorNewItems": "none",
            "seasonType": "official",
            "seasons": [{"seasonNumber": 1, "monitored": False}],
            "statistics": {"episodeFileCount": 3},
        }
        full = dict(
            row,
            seasons=[dict(row["seasons"][0], images=["image"])],
            statistics=dict(row["statistics"], sizeOnDisk=5000),
            images=["cover"],
        )
        for ascii_only in (False, True):
            payload = json.dumps([full, dict(full, id=9, tvdbId=43)], ensure_ascii=ascii_only, indent=2)
            self.network.return_value = BytesIO((" \r\n" + payload + "\t").encode())
            with patch.object(stream, "CHUNK", 3):
                self.assertEqual(self.series.titles(self.series.primary), {42: row, 43: dict(row, id=9, tvdbId=43)})

    def test_incomplete_duplicate_or_malformed_catalog_never_returns_a_partial_index(self):
        valid = b'{"tmdbId":1}'
        for payload in (
            b"",
            b"{}",
            b"[",
            b"[1]",
            b"[," + valid + b"]",
            b"[" + valid,
            b"[" + valid + b",]",
            b"[" + valid + valid + b"]",
            b"[" + valid + b"," + valid + b"]",
            b"[]{}",
            b'[{"tmdbId":1,"tmdbId":2}]',
            b'[{"tmdbId":1,"title":{}}]',
            b'[{"tmdbId":1,"size":NaN}]',
            b"[" + valid + b',{"title":"\xf0',
        ):
            self.network.return_value = BytesIO(payload)
            with self.subTest(payload=payload), self.assertRaises(ValueError):
                self.movie.titles(self.movie.primary)

    def test_incomplete_http_body_is_rejected_even_if_array_looks_complete(self):
        for field, value in (("status", 206), ("length", 100)):
            response = BytesIO(b"[]")
            setattr(response, field, value)
            with self.assertRaises(ValueError):
                stream.read_titles(response, "movie")
        response = BytesIO(b"")
        with patch.object(response, "read", side_effect=IncompleteRead(b"[")), self.assertRaises(ValueError):
            stream.read_titles(response, "movie")

    def test_request_title_count_and_retention_budgets_are_independent(self):
        for limit in ("MAX_RESPONSE_BYTES", "MAX_TITLE_BYTES", "MAX_TITLES", "MAX_RETAINED_BYTES"):
            with self.subTest(limit=limit), patch.object(stream, limit, 1), self.assertRaises(ValueError):
                stream.read_titles(BytesIO(b'[{"tmdbId":1},{"tmdbId":2}]'), "movie")

    def test_streaming_never_expands_other_routes_or_the_general_api(self):
        for path, method in (("movie/editor", "PUT"), ("command", "POST"), ("episode", "GET")):
            with self.assertRaises(ValueError):
                arr_client._request_api(
                    "ad_radarr", "https://arr.invalid", path, method, credential="fixture", catalog=True
                )
        self.network.assert_not_called()
        for path, query in (("episode", None), ("movie", {"tmdbId": 1})):
            self.network.return_value = BytesIO(b" " * (8 * 1024 * 1024 + 1))
            with self.assertRaisesRegex(RuntimeError, "oversized"):
                self.movie.get(self.movie.primary, path, query)
        self.network.return_value = BytesIO(b" " * (8 * 1024 * 1024 + 1))
        with self.assertRaisesRegex(RuntimeError, "oversized"):
            arr_client._request_api("primary_radarr", "https://arr.invalid", "movie", "GET", credential="fixture")
