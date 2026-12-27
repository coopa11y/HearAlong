"""Shared season fixture with simulated episode worker processes."""

from __future__ import annotations

import json
import os
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from hearalong_companion_engine.batch import runner
from hearalong_companion_engine.batch.worker import main as worker_main
from hearalong_companion_engine.config import SyncConfig


@pytest.fixture
def season(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path / "local"))
    monkeypatch.setattr(runner.tempfile, "gettempdir", lambda: str(tmp_path))
    pairs = []
    for n in range(1, 5):
        video, ad = tmp_path / f"video{n}.mkv", tmp_path / f"ad{n}.wav"
        video.write_bytes(b"video")
        ad.write_bytes(b"audio")
        pairs.append(
            SimpleNamespace(
                key=SimpleNamespace(label=f"S01E{n:02d}"),
                video_path=video,
                ad_path=ad,
                output_path=tmp_path / "output" / f"S01E{n:02d}.mkv",
            )
        )
    state = SimpleNamespace(
        pairs=pairs,
        state_dir=tmp_path / "state",
        processes=[],
        active=0,
        peak=0,
        behaviors={},
        duration=0.01,
        terminated=[],
        environments=[],
    )
    lock = threading.Lock()
    monkeypatch.setattr(
        runner, "_output_lock_path", lambda output: tmp_path / "reservations" / (Path(output).name + ".lock")
    )

    class FakeProcess:
        def __init__(self, command, **kwargs):
            assert command[:3] == [runner.sys.executable, "-m", "hearalong_companion_engine.batch.worker"]
            assert kwargs["stderr"] == runner.subprocess.STDOUT
            self.spec = json.loads(Path(command[-1]).read_text(encoding="utf-8"))
            self.spec_path = command[-1]
            self.env = kwargs["env"]
            self.returncode = None
            self.deadline = time.monotonic() + state.duration
            self.pid = 98765
            with lock:
                state.active += 1
                state.peak = max(state.peak, state.active)
                state.processes.append(self)
                state.environments.append(kwargs["env"])

        def finish(self, canceled=False):
            if self.returncode is not None:
                return
            behavior = state.behaviors.get(self.spec["label"], "completed")
            if behavior == "identity_failed" and not canceled:
                self.returncode = worker_main([self.spec_path])
                with lock:
                    state.active -= 1
                return
            status = "failed" if behavior == "failed_local" else behavior
            self.returncode = -15 if canceled else {"completed": 0, "needs_review": 1, "failed": 2}[status]
            if not canceled:
                if status in {"completed", "needs_review"}:
                    from hearalong_companion_engine.batch.transaction import content_signature

                    path = (
                        Path(self.spec["output_path"])
                        if status == "completed"
                        else Path(self.spec["work_path"]) / "rendered" / "review.mkv"
                    )
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(b"completed-media")
                    Path(self.spec["report_path"]).write_text('{"confidence": 0.9}', encoding="utf-8")
                    runner.atomic_json(
                        Path(self.spec["qc_path"]), {"status": "pass" if status == "completed" else "review"}
                    )
                    if status == "completed":
                        runner.atomic_json(
                            Path(self.spec["commit_path"]),
                            {
                                "phase": "transfer_verified",
                                "fingerprint": self.spec["fingerprint"],
                                **{
                                    f"{name}_signature": content_signature(self.spec[f"{name}_path"])
                                    for name in ("output", "report", "qc")
                                },
                            },
                        )
                payload = {"attempt_id": self.spec["attempt_id"], "status": status}
                if status == "completed":
                    payload["phase"] = "transfer_verified"
                elif status == "needs_review":
                    payload.update(
                        phase="processed",
                        retained_local_path=str(path),
                        error="Local quality checks require review; output has not been published.",
                    )
                    runner.atomic_json(
                        Path(self.spec["progress_path"]),
                        {
                            "phase": "processed",
                            "fingerprint": self.spec["fingerprint"],
                            "work_path": self.spec["work_path"],
                            "local_path": str(path),
                        },
                    )
                if status == "failed":
                    payload.update(error="Share unavailable", retained_local_path="retained-local.mkv")
                if behavior == "failed_local":
                    from hearalong_companion_engine.media.output import OutputPublicationError, staged_output

                    try:
                        staging_dir = self.env["HEARALONG_PREPARATION_STAGING_DIR"]
                        with (
                            patch.dict(os.environ, HEARALONG_PREPARATION_STAGING_DIR=staging_dir),
                            staged_output(Path(self.spec["output_path"])) as local_path,
                        ):
                            local_path.write_bytes(b"completed-local-media")
                    except OutputPublicationError as exc:
                        payload.update(error=str(exc), retained_local_path=str(exc.local_path))
                runner.atomic_json(Path(self.spec["result_path"]), payload)
            with lock:
                state.active -= 1

        def poll(self):
            if time.monotonic() >= self.deadline:
                self.finish()
            return self.returncode

        def wait(self, timeout=None):
            self.finish()
            return self.returncode

    def stop(proc):
        state.terminated.append(proc)
        proc.finish(canceled=True)

    monkeypatch.setattr(runner.subprocess, "Popen", FakeProcess)
    monkeypatch.setattr(runner, "_stop_process_tree", stop)
    state.run = lambda selected=None, **kw: runner.run_season(
        pairs if selected is None else selected,
        config=kw.pop("config", SyncConfig(device="cpu")),
        jobs=kw.pop("jobs", 2),
        threads_per_job=kw.pop("threads_per_job", 2),
        state_dir=kw.pop("state_dir", state.state_dir),
        **kw,
    )
    return state
