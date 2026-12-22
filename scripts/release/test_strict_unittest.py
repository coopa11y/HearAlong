"""Exercise the same discovery and exit codes as the release checks."""

import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from textwrap import dedent

RUNNER = Path(__file__).with_name("strict_unittest.py").resolve()


class DiscoveryTests(unittest.TestCase):
    def discover(self, source, *options):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "case_example.py").write_text("import unittest\n" + dedent(source), encoding="utf-8")
            (root / "test_unrelated.py").write_text("raise AssertionError('pattern ignored')", encoding="utf-8")
            return subprocess.run(
                [sys.executable, str(RUNNER), "-s", directory, "-p", "case_*.py", *options],
                cwd=root,
                check=False,
                capture_output=True,
                text=True,
                timeout=30,
            )

    def test_discovery_respects_start_directory_pattern_and_name_filter(self):
        run = self.discover(
            """
            class Example(unittest.TestCase):
                def test_selected(self):
                    pass

                def test_unrelated(self):
                    self.fail("name filter ignored")
            """,
            "-v",
            "-k",
            "selected",
        )
        self.assertEqual(0, run.returncode, run.stderr)
        self.assertIn("test_selected", run.stderr)

    def test_empty_suite_fails(self):
        run = self.discover("")
        self.assertNotEqual(0, run.returncode)
        self.assertIn("No tests ran", run.stderr)

    def test_runtime_skip_fails_even_with_a_passing_test(self):
        run = self.discover("""
            class Example(unittest.TestCase):
                def test_pass(self):
                    pass

                def test_missing(self):
                    self.skipTest("missing fixture")
        """)
        self.assertNotEqual(0, run.returncode)
        self.assertIn("Unexpected skip:", run.stderr)
        self.assertIn("test_missing", run.stderr)
        self.assertIn("missing fixture", run.stderr)

    def test_setup_skips_fail_even_before_a_test_starts(self):
        examples = {
            "module import": 'raise unittest.SkipTest("module import")',
            "module setup": """
                def setUpModule():
                    raise unittest.SkipTest("module setup")

                class Example(unittest.TestCase):
                    def test_case(self):
                        pass
            """,
            "class setup": """
                class Example(unittest.TestCase):
                    @classmethod
                    def setUpClass(cls):
                        raise unittest.SkipTest("class setup")

                    def test_case(self):
                        pass
            """,
        }
        for reason, source in examples.items():
            with self.subTest(reason=reason):
                run = self.discover(source)
                self.assertNotEqual(0, run.returncode)
                self.assertIn("Unexpected skip:", run.stderr)
                self.assertIn(reason, run.stderr)

    def test_ordinary_failures_still_fail(self):
        run = self.discover("""
            class Example(unittest.TestCase):
                def test_case(self):
                    self.fail("fixture assertion failed")
        """)
        self.assertNotEqual(0, run.returncode)
        self.assertIn("fixture assertion failed", run.stderr)
