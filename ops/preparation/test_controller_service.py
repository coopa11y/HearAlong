import json
import os
import sqlite3
import time
import unittest
from contextlib import closing
from itertools import pairwise
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch

from test_mappings import TEST_MAPPINGS

os.environ["HEARALONG_PREPARATION_MAPPINGS"] = json.dumps(TEST_MAPPINGS)
import controller_service as service
import monitor
import ui_search_requests as ui


class Finished(Exception):
    pass


class SimulatedLane:
    """The full job occupies the single lane for 750 simulated seconds."""

    def __init__(self, **kwargs):
        self.busy_until = 0

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        pass

    def submit(self, function, *args):
        if not self.done():
            raise AssertionError("A second background task overlapped the first.")
        self.busy_until = time.monotonic() + (750 if function.__name__ == "full_pass" else 0)
        self.value = function(*args)
        return self

    def done(self):
        return time.monotonic() >= self.busy_until

    def result(self):
        return self.value


class ControllerServiceTests(unittest.TestCase):
    def exercise(self, editor=False, enabled=True, verified=True):
        with TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            queue = root / "request.sqlite"
            pair = root / "pair.sqlite"
            env = {
                "HEARALONG_UI_COMPANION_SEARCH": "1",
                "HEARALONG_ARR_PAIR_DB": str(pair),
                "HEARALONG_COMPANION_SEARCH_REQUEST_DB": str(queue),
            }
            if editor:
                env["HEARALONG_ARR_SETTINGS_DIR"] = str(root)
            passes, heartbeats = [], []
            now = 10000

            def full_pass():
                passes.append(now)

            def sleep(delay):
                nonlocal now
                with closing(sqlite3.connect(queue)) as db, db:
                    heartbeats.append(ui.meta(db, "heartbeat"))
                    if now == 10100:
                        db.execute("INSERT INTO search_requests VALUES('tmdb:42','queued',?,?,'pin')", (now, now))
                now += delay
                if now > 11800:
                    raise Finished

            with closing(sqlite3.connect(queue)) as db:
                ui.schema(db)
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(time, "time", new=lambda: now),
                patch.object(time, "monotonic", new=lambda: now),
                patch.object(time, "sleep", new=sleep),
                patch.object(service, "ThreadPoolExecutor", new=SimulatedLane),
                patch.object(service, "plugin_enabled", return_value=enabled),
                patch.object(service.arr_settings, "process_settings", return_value=False) as edit,
                patch.object(ui.search, "companion_search_enabled", return_value=True),
                patch.object(ui.search, "JOURNAL_PATH", pair),
                patch.object(ui.search, "load_manifest", return_value={"fixture": True}),
                patch.object(ui, "published_bindings", return_value={"movie": "pin"}),
                patch.object(ui.search, "submit", side_effect=ui.search.NotSubmitted("fixture")) as send,
                self.assertRaises(Finished),
            ):
                service.serve(root, 900, full_pass, lambda _: None, lambda: verified)
            self.assertEqual(edit.called, enabled and editor)
            if not enabled or not verified:
                send.assert_not_called()
                self.assertEqual(set(heartbeats), {0})
                return
            self.assertEqual(passes, [10000, 10900, 11800])
            send.assert_called_once()
            gap = max(b - a for a, b in pairwise(heartbeats))
            print(f"Controller fixture: editor={editor}, maxHeartbeatGapSeconds={gap}")
            self.assertEqual(heartbeats, list(range(10000, 11801, 5)))

    def test_slow_scan_and_optional_editor_do_not_interrupt_requests(self):
        self.exercise(editor=False)
        self.exercise(editor=True)

    def test_disabled_and_unverified_never_dispatch(self):
        self.exercise(enabled=False, editor=True)
        self.exercise(verified=False)

    def test_pause_stops_new_work_reports_once_and_resumes_immediately(self):
        # Keep each policy stable through all checks within a single poll.
        states = iter([False, True, True, False, False, True])
        enabled = next(states)
        turns = []
        pulses = []
        slices = []
        now = 0

        def sleep(delay):
            nonlocal enabled, now
            now += delay
            enabled = next(states, None)
            if enabled is None:
                raise Finished

        def scan():
            turns.append(now)

        with (
            patch.dict(os.environ, {}, clear=True),
            patch.object(time, "monotonic", new=lambda: now),
            patch.object(time, "sleep", new=sleep),
            patch.object(service, "ThreadPoolExecutor", new=SimulatedLane),
            patch.object(service, "plugin_enabled", new=lambda _: enabled),
            patch.object(ui, "tick", new=lambda _: pulses.append(now)),
            patch.object(service, "advance_inventory", new=lambda *_: slices.append(now)),
            patch("builtins.print") as output,
            self.assertRaises(Finished),
        ):
            service.serve(Path("."), 900, scan, lambda _: None, lambda: True)
        self.assertEqual(turns, [5, 25])
        self.assertEqual(pulses, [5, 10, 25])
        self.assertEqual(slices, [10])
        self.assertEqual([json.loads(call.args[0])["disabled"] for call in output.call_args_list], [0, 1, 0])

    def test_dry_run_skips_service(self):
        args = SimpleNamespace(dry_run=True, once=False)
        with (
            patch.object(monitor, "run_cycle", return_value={}) as cycle,
            patch.object(time, "sleep", side_effect=Finished),
            patch.object(service, "serve") as background,
            self.assertRaises(Finished),
        ):
            monitor.monitor_loop(args, "arr")
        cycle.assert_called_once_with(True)
        background.assert_not_called()
