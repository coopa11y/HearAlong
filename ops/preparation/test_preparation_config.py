import os
import time
from contextlib import redirect_stderr
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from aligned_artifacts import output_capacity
from preparation_config import engine_environment, minimum_confidence, preparation_setting


class PreparationNamingTests(TestCase):
    def test_historical_options_and_engine_environment(self):
        legacy = {
            "ADSYNC_DEVICE": "cpu",
            "ADSYNC_THREADS": "3",
            "ADSYNC_CACHE_DIR": "/private/cache",
            "ADSYNC_WORK_DIR": "/private/work",
            "ADSYNC_CONTROL_PATH": "/private/control",
            "ADSYNC_COMMAND_TIMEOUT_SECONDS": "123",
            "ADSYNC_MINIMUM_CONFIDENCE": "0.96",
            "HEARALONG_ADSYNC_MIN_FREE_BYTES": "456",
        }
        warnings = StringIO()
        with patch.dict(os.environ, legacy, clear=True), redirect_stderr(warnings):
            engine = engine_environment()
            self.assertEqual(engine["HEARALONG_PREPARATION_THREADS"], "3")
            self.assertEqual(engine["HEARALONG_PREPARATION_DEVICE"], "cpu")
            self.assertEqual(engine["HEARALONG_PREPARATION_CACHE_DIR"], "/private/cache")
            self.assertEqual(preparation_setting("WORK_DIR"), "/private/work")
            self.assertEqual(preparation_setting("CONTROL_PATH"), "/private/control")
            self.assertEqual(minimum_confidence(), 0.96)
            self.assertEqual(preparation_setting("MIN_FREE_BYTES"), "456")
            self.assertEqual(preparation_setting("COMMAND_TIMEOUT_SECONDS"), "123")
            self.assertEqual(engine_environment()["HEARALONG_PREPARATION_THREADS"], "3")
        self.assertEqual(warnings.getvalue().count("option ADSYNC_THREADS;"), 1)
        self.assertNotIn("/private/", warnings.getvalue())

    def test_worker_reads_named_settings_and_falls_back_to_defaults(self):
        with patch.dict(
            os.environ,
            {"HEARALONG_PREPARATION_MINIMUM_CONFIDENCE": "0.95", "HEARALONG_PREPARATION_MAPPINGS": "[]"},
            clear=True,
        ):
            self.assertEqual(preparation_setting("MAPPINGS"), "[]")
            self.assertEqual(minimum_confidence(), 0.95)
            self.assertEqual(preparation_setting("WORK_DIR", "/work"), "/work")

    def test_storage_cleanup_preserves_the_active_legacy_generation(self):
        with TemporaryDirectory() as temp, patch.dict(os.environ, {"HEARALONG_PREPARATION_MIN_FREE_BYTES": "0"}):
            root = Path(temp).resolve()
            active = ("Movie.ad.1111111111111111.mka", "Movie.adsync-report.1111111111111111.json")
            retired = (
                "Movie.ad.2222222222222222.mka",
                "Movie.adsync-report.2222222222222222.json",
                "Movie.companion.2222222222222222.mka",
                "Movie.alignment-report.2222222222222222.json",
            )
            other = "Other.ad.2222222222222222.mka"
            old = time.time() - 7 * 3600
            for name in (*active, *retired, other):
                file = root / name
                file.touch()
                os.utime(file, (old, old))
            output_capacity(
                root / "Movie.companion.mka",
                root / "Movie.alignment-report.json",
                {"audioFile": active[0], "reportFile": active[1]},
                output_root=root,
            )
            self.assertEqual({file.name for file in root.iterdir()}, {*active, other})
