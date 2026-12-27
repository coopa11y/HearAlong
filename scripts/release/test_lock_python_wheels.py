"""Contract checks for the wheel-lock generator used by release tooling."""

import importlib.util
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("wheel_locker", Path(__file__).with_name("lock-python-wheels.py"))
wheel_locker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(wheel_locker)


def wheel(name, digest, version="1.2.3"):
    return {
        "metadata": {"name": name, "version": version},
        "download_info": {
            "url": f"https://files.pythonhosted.org/packages/{name}.whl",
            "archive_info": {"hashes": {"sha256": digest * 64}},
        },
    }


class WheelLockTests(unittest.TestCase):
    def test_merges_platform_hashes_without_duplicating_universal_wheels(self):
        pure = wheel("Shared_Wheel", "a")
        self.assertEqual(
            wheel_locker.combine_wheels(
                [
                    {"install": [pure, wheel("native", "b")]},
                    {"install": [wheel("native", "c"), pure]},
                ]
            ),
            {("shared-wheel", "1.2.3"): ["a" * 64], ("native", "1.2.3"): ["b" * 64, "c" * 64]},
        )

    def test_refuses_different_versions_or_missing_packages(self):
        first = {"install": [wheel("native", "a")]}
        for second in [wheel("native", "b", "2.0.0"), wheel("other", "b")]:
            with self.assertRaisesRegex(ValueError, "disagree"):
                wheel_locker.combine_wheels([first, {"install": [second]}])

    def test_refuses_missing_yanked_or_non_pypi_wheels(self):
        with self.assertRaises(ValueError):
            wheel_locker.combine_wheels([{"install": []}])
        unsafe = wheel("native", "b")
        with self.assertRaises(ValueError):
            wheel_locker.wheel_pin({**unsafe, "is_yanked": True})
        unsafe["download_info"]["url"] = "https://example.com/native.whl"
        with self.assertRaises(ValueError):
            wheel_locker.wheel_pin(unsafe)
