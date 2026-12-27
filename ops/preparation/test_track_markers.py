import unittest

from preparation_errors import PreparationError
from preparation_track import Track, read_shared_contract, select_track


class TrackMarkerContract(unittest.TestCase):
    def test_shared_track_markers_and_selection(self):
        cases = read_shared_contract("track-markers.json")["examples"]
        regular = {"index": 0, "codec_type": "audio", "tags": {"language": "spa", "title": "Español"}}
        for case in cases:
            with self.subTest(title=case["title"]):
                candidate = {
                    "index": 1,
                    "codec_type": "audio",
                    "tags": {"language": "spa", "title": case["title"]},
                    "disposition": {"visual_impaired": int(case["flagged"]), "default": 1},
                }
                details = {"streams": [regular, candidate]}
                if case["described"]:
                    self.assertEqual(select_track(details, Track("spa", "description"))["index"], 1)
                    self.assertEqual(select_track(details, Track("spa", "standard"))["index"], 0)
                else:
                    with self.assertRaises(PreparationError):
                        select_track(details, Track("spa", "description"))
                    expected = 0 if "Commentary" in case["title"] else 1
                    self.assertEqual(select_track(details, Track("spa", "standard"))["index"], expected)
