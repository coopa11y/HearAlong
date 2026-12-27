import os
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from hearalong_companion_engine import __version__
from hearalong_companion_engine.cli import app
from hearalong_companion_engine.hardware import effective_thread_count
from hearalong_companion_engine.media.output import resolve_output_path
from typer.testing import CliRunner


class CliContractTests(TestCase):
    def test_version_uses_the_executable_name_without_probing_dependencies(self):
        with patch("hearalong_companion_engine.utils.subprocesses.check_dependencies") as probe:
            for flag in ("--version", "-V"):
                result = CliRunner().invoke(app, [flag])
                self.assertEqual(result.exit_code, 0, result.output)
                self.assertEqual(result.output.strip(), f"hearalong-companion {__version__}")
            probe.assert_not_called()

    def test_analysis_uses_the_worker_environment_and_respects_cli_overrides(self):
        with (
            TemporaryDirectory() as temp,
            patch.dict(os.environ, {"HEARALONG_PREPARATION_THREADS": "3", "HEARALONG_PREPARATION_DEVICE": "cpu"}),
            patch("hearalong_companion_engine.utils.subprocesses.check_dependencies"),
            patch("hearalong_companion_engine.cli.setup_logging"),
            patch("hearalong_companion_engine.cli._run_analysis") as analyze,
        ):
            video, companion = (Path(temp, name) for name in ("primary.mkv", "companion.mka"))
            for file in (video, companion):
                file.write_bytes(b"fixture")
            args = ["analyze", str(video), str(companion)]
            result = CliRunner().invoke(app, args)
            self.assertEqual(result.exit_code, 0, result.output)
            self.assertEqual(analyze.call_args.kwargs["config"].device, "cpu")
            self.assertEqual(analyze.call_args.kwargs["config"].threads, 3)
            self.assertEqual(effective_thread_count(), 3)
            result = CliRunner().invoke(app, [*args, "--threads", "1"])
            self.assertEqual(result.exit_code, 0, result.output)
            self.assertEqual(analyze.call_args.kwargs["config"].threads, 1)

    def test_output_directory_is_taken_from_the_new_environment_name(self):
        with TemporaryDirectory() as temp:
            folder = Path(temp).resolve()
            with patch.dict(os.environ, {"HEARALONG_PREPARATION_OUTPUT_DIR": str(folder / "prepared")}):
                video = folder / "primary.mkv"
                output = resolve_output_path(video, None, None)
                self.assertEqual(output.parent, folder / "prepared")
