"""A completed engine run must not silently omit any selected checks."""

import pytest


class RequireTests:
    def __init__(self):
        self.skipped = set()

    def pytest_collectreport(self, report):
        if report.skipped:
            self.skipped.add(report.nodeid)

    def pytest_runtest_logreport(self, report):
        if report.skipped:
            self.skipped.add(report.nodeid)

    def pytest_sessionfinish(self, session, exitstatus):
        if self.skipped and exitstatus == pytest.ExitCode.OK:
            session.exitstatus = pytest.ExitCode.TESTS_FAILED

    def pytest_terminal_summary(self, terminalreporter):
        if self.skipped:
            terminalreporter.write_sep("=", "Unexpected skipped tests")
            for name in sorted(self.skipped):
                terminalreporter.write_line(name)


def pytest_configure(config):
    config.pluginmanager.register(RequireTests(), "hearalong-required-tests")
