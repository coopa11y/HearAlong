"""Run unittest discovery and require a nonempty run without skipped tests."""

import sys
import unittest


class StrictResult(unittest.TextTestResult):
    def wasSuccessful(self):
        return super().wasSuccessful() and self.testsRun > 0 and not self.skipped

    def printErrors(self):
        super().printErrors()
        for test, reason in self.skipped:
            self.stream.writeln(f"Unexpected skip: {test}: {reason}")
        if not self.testsRun and not self.skipped and not self.errors:
            self.stream.writeln("No tests ran. Check the discovery directory, pattern and name filters.")


class StrictRunner(unittest.TextTestRunner):
    resultclass = StrictResult


if __name__ == "__main__":
    unittest.main(module=None, argv=[sys.argv[0], "discover", *sys.argv[1:]], testRunner=StrictRunner)
