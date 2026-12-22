"""Contracts for the dependency-free worker/engine complexity gate."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from check_python_complexity import check_tree


class FunctionBudgetTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.folder = Path("runtime")
        (self.root / self.folder).mkdir()
        self.source = self.root / self.folder / "jobs.py"

    def check(self, code):
        self.source.write_text(code, encoding="utf-8")
        return check_tree(self.root, self.folder)

    def test_excludes_blank_lines_comments_and_test_modules(self):
        code = "def job():\n" + "    pass\n" * 99
        self.source.with_name("test_jobs.py").write_text(code + "    pass\n", encoding="utf-8")
        self.assertEqual([], self.check(code + "    # ignored\n\n" * 200))
        self.assertIn("101/100 code lines", self.check(code + "    pass\n")[0])

    def test_nested_async_method_does_not_charge_parent(self):
        source = "class Jobs:\n    def start(self):\n        async def task():\n"
        issues = self.check(source + "            if ready: return\n" * 30 + "        return task\n")
        self.assertEqual(1, len(issues))
        self.assertIn("jobs.py:3: Jobs.start.task:", issues[0])
        self.assertIn("31/30 complexity", issues[0])

    def test_boolean_short_circuit_and_comprehension_filters_count(self):
        expression = " and ".join(["ready"] * 29)
        issues = self.check(f"def task():\n    return [v for v in items if {expression}]\n")
        self.assertIn("31/30 complexity", issues[0])

    def test_all_oversized_functions_are_reported(self):
        code = "def job():\n" + "    pass\n" * 100
        self.assertEqual(2, len(self.check(code + code.replace("job", "other"))))

    def test_missing_production_tree_is_not_a_pass(self):
        self.assertIn("no production Python files", check_tree(self.root, self.folder)[0])
