"""The installed test image must use the same skip policy as the source tree."""

from types import SimpleNamespace

import pytest


def test_engine_run_rejects_incomplete_collection_and_execution(pytestconfig):
    plugin = pytestconfig.pluginmanager.get_plugin("hearalong-required-tests")
    assert plugin is not None, "Missing root conftest.py or pytest configuration in engine test package"
    for hook in ("pytest_collectreport", "pytest_runtest_logreport"):
        guard = type(plugin)()
        session = SimpleNamespace(exitstatus=pytest.ExitCode.OK)
        getattr(guard, hook)(SimpleNamespace(skipped=True, nodeid="example"))
        guard.pytest_sessionfinish(session, session.exitstatus)
        assert session.exitstatus == pytest.ExitCode.TESTS_FAILED
