#!/usr/bin/env python3
"""Safely prepare aligned, audio-only HearAlong artifacts."""

from __future__ import annotations

import argparse
from functools import partial
import json
import os
from pathlib import Path, PurePosixPath
from path_safety import safe_unlink
from probe_contract import verify_full_timeline
import re
import shutil
import subprocess
import sys
import uuid
from job_staging import work_lock
from ending_policy import ending_cutoff, ending_rule, receipt_rule, rule_fields
from decoder_client import probe_isolated
from preparation_errors import PreparationDeferred, PreparationError
from preparation_config import engine_environment, minimum_confidence as configured_minimum_confidence, preparation_setting
from preparation_mappings import MEDIA_EXTENSIONS, MediaMapping, load_mappings, resolve_input
from preparation_mappings import canonical_source as mapped_source, discover_pairs as mapped_pairs, source_details as mapped_details
from preparation_track import Track, requested_track, select_track
from preparation_retry import retryable_failure
from ready_index import read_bounded_receipt
from aligned_artifacts import (atomic_copy, atomic_json, attempt_path, hash_file, output_capacity,
                               publish_generation, ready_audio_path, receipt_asset, review_artifacts, review_receipt, utc_now)
from alignment_validation import (
    equal_runtime_terminal_candidate, review_assessment, substantial_unmatched_spans,
    validate_alignment_report, validate_linear_fingerprint,
)

ENGINE_ORIGIN_FILE = Path("/opt/companion-engine/ENGINE_ORIGIN_COMMIT")
ENGINE_COMMAND = "hearalong-companion"
PREPARATION_ENGINE_REVISION = ENGINE_ORIGIN_FILE.read_text(encoding="ascii").strip() if ENGINE_ORIGIN_FILE.is_file() else "unversioned"
MAPPINGS = load_mappings()
OUTPUT_ROOT = Path("/output")
WORK_ROOT = Path(preparation_setting("WORK_DIR", "/work")) / "jobs"
ENDING_POLICY_PATH = Path(os.environ.get("HEARALONG_ENDING_POLICY_PATH", "/worker-policy/endings.json"))


def canonical_source(video: Path) -> tuple[str, str, Path]:
    return mapped_source(video, MAPPINGS)


def source_details(source_path: str) -> tuple[str, PurePosixPath]:
    return mapped_details(source_path, MAPPINGS)


def output_paths(video: Path) -> tuple[Path, Path, Path, str]:
    source_path, group, relative = canonical_source(video)
    base = OUTPUT_ROOT / group / relative.with_suffix("")
    audio = base.with_name(f"{base.name}.companion.mka")
    receipt = base.with_name(f"{base.name}.hearalong.json")
    report = base.with_name(f"{base.name}.alignment-report.json")
    return audio, receipt, report, source_path


def probe(path: Path) -> dict[str, object]:
    if os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1":
        return probe_isolated(path)
    result = subprocess.run(
        ["ffprobe", "-v", "error", "-protocol_whitelist", "file,pipe", "-format_whitelist",
         "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi,mpegts,mpeg,mp3,flac,wav,ogg,aac,ac3,eac3,asf,aiff,ape",
         "-show_streams", "-show_format", "-of", "json", str(path)],
        check=True,
        text=True,
        capture_output=True,
        timeout=60,
    )
    return json.loads(result.stdout)


def media_duration(path: Path) -> float:
    return float(probe(path).get("format", {}).get("duration", 0))


def require_english_ad(details: dict) -> dict:
    return select_track(details, Track())


def run_media_command(command: list[str], *, lock_fd: int | None, **options):
    timeout = max(1, int(preparation_setting("COMMAND_TIMEOUT_SECONDS", "7200")))
    if lock_fd is not None:
        options["pass_fds"] = (lock_fd,)
    return subprocess.run(command, timeout=timeout, **options)


def run_analysis(run, command, staged_report: Path, description: str) -> dict:
    result = run(command, check=False)
    if result.returncode != 0:
        raise PreparationDeferred(f"The alignment engine did not complete {description} (exit {result.returncode}); retry on the worker before replacing any media.")
    try:
        report = json.loads(staged_report.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise PreparationDeferred(f"The alignment engine did not return a readable {description} report.") from error
    if not isinstance(report, dict) or not report:
        raise PreparationDeferred(f"The alignment engine did not return a valid {description} report.")
    return report


def analysis_mode(manual_warp: bool, auto_warp: bool) -> str:
    return "warp" if manual_warp else "auto" if auto_warp else "drift"


def analyze_alignment(run, analysis_command, staged_report, report_path, report_state, minimum_confidence, video_duration, companion_duration, allow_warp=True, ending_after_percent=None):
    report = run_analysis(run, analysis_command, staged_report, "analysis")
    report_state[0] = report
    if report_path:
        atomic_copy(staged_report, report_path)
    selected_mode = "auto"
    try:
        validate_alignment_report(report, minimum_confidence, video_duration, companion_duration, ending_after_percent)
    except PreparationError as initial_error:
        reason = str(initial_error)
        terminal_candidate = reason.startswith("Fingerprint evidence is missing") and equal_runtime_terminal_candidate(
            substantial_unmatched_spans(report), video_duration, companion_duration,
        )
        if not reason.startswith("Alignment confidence") and not terminal_candidate:
            raise
        if not allow_warp:
            raise PreparationDeferred(f"{reason} Automatic warp is disabled.") from initial_error
        if analysis_command[-2:] == ["--mode", "warp"]:
            raise
        warp_command = (analysis_command[:-2] if analysis_command[-2:-1] == ["--mode"] else analysis_command) + ["--mode", "warp"]
        staged_report.unlink(missing_ok=True)
        report = run_analysis(run, warp_command, staged_report, "forced-warp analysis")
        report_state[0] = report
        if report_path:
            atomic_copy(staged_report, report_path)
        validate_alignment_report(report, minimum_confidence, video_duration, companion_duration, ending_after_percent)
        selected_mode = "warp"
    return selected_mode


def render_audio(run, companion_source: Path, stream: dict, report: Path, duration: float, output: Path, allow_warp: bool,
                 verified_through: float | None = None, selection: Track = Track()) -> None:
    intermediate = output.with_name("rendered-companion.mka") if selection.kind == "standard" else output
    command = [
        ENGINE_COMMAND, "render-audio", str(companion_source), str(report), str(intermediate),
        "--ad-stream", str(stream["index"]), "--duration", str(duration),
        "--language", selection.language, "--ad-title", selection.title,
    ]
    if allow_warp:
        command.append("--allow-warp")
    if verified_through is not None:
        command.extend(["--verified-through", str(verified_through)])
    try:
        run(command, check=True)
        if intermediate != output:
            # The pinned engine always flags its output as described. Preserve
            # encoded audio bit-for-bit while clearing that flag for regular tracks.
            run(["ffmpeg", "-nostdin", "-v", "error", "-protocol_whitelist", "file,pipe",
                 "-f", "matroska", "-i", str(intermediate), "-map", "0:a:0", "-c:a", "copy",
                 "-disposition:a:0", "0", str(output)], check=True)
            intermediate.unlink()
        metadata = probe(output)
        select_track(metadata, selection)
        verify_full_timeline(metadata, duration)
    except (ValueError, OSError, subprocess.SubprocessError, RuntimeError) as error:
        raise PreparationDeferred(f"Audio-only rendering needs review: {error}") from error


def prepare_pair(video_arg: Path, companion_arg: Path, minimum_confidence: float, force: bool = False, manual_warp: bool = False) -> str:
    if os.environ.get("HEARALONG_CONTROLLER_ONLY") == "1":
        raise RuntimeError("The Arr controller cannot prepare or decode media.")
    with work_lock(WORK_ROOT) as lock:
        run = partial(run_media_command, lock_fd=lock)
        return prepare_locked_pair(video_arg, companion_arg, minimum_confidence, force, run, manual_warp)

def input_generation(info: os.stat_result) -> tuple[int, ...]:
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def pair_generation(video: os.stat_result, companion: os.stat_result) -> list[list[str]]:
    # The same files have distinct mount identities across containers. Inode,
    # size, mtime and ctime bind evidence to the generation without st_dev.
    return [[str(field) for field in input_generation(info)[1:]] for info in (video, companion)]


def matching_ready_audio(receipt_path, receipt, source_path, proof):
    if not receipt or receipt.get("sourcePath") != source_path or receipt.get("pairGeneration") != proof:
        return None
    return ready_audio_path(receipt_path, receipt)


def require_same_inputs(video: Path, primary: os.stat_result, companion: Path, secondary: os.stat_result) -> None:
    if input_generation(video.stat()) != input_generation(primary) or input_generation(companion.stat()) != input_generation(secondary):
        raise PreparationDeferred("A source changed while audio was being prepared. Retry using the new file generation.")


def promote_verified_review(existing, outputs, inputs, selection, minimum_confidence, durations, verify_inputs) -> bool:
    """Reuse a reviewed render only when the saved report and all three inputs still verify."""
    audio_path, report_path, receipt_path, source_path = outputs
    video, companion = inputs
    if not (existing and existing.get("state") == "review-required" and existing.get("sourcePath") == source_path
            and existing.get("preparationTrack", {"language": "eng", "kind": "description"}) == vars(selection)):
        return False
    try:
        pair = review_artifacts(audio_path, report_path, existing)
        if not pair:
            return False
        audio_path, report_path = pair
        report = json.loads(report_path.read_text(encoding="utf-8"))
        rule = ending_rule(ENDING_POLICY_PATH, source_path)
        if receipt_rule(existing) != rule:
            return False
        confidence = validate_alignment_report(report, minimum_confidence, *durations, rule)
        if (existing.get("sourceSha256") != hash_file(video)
                or existing.get("adSourceSha256") != hash_file(companion)
                or existing.get("audioSha256") != hash_file(audio_path)):
            return False
        primary, secondary = video.stat(), companion.stat()
        verify_inputs()
        published = {**existing, "state": "ready", "generatedAt": utc_now(), "confidence": confidence,
                     "sourceSize": str(primary.st_size), "sourceMtimeNs": str(primary.st_mtime_ns),
                     "pairGeneration": pair_generation(primary, secondary)}
        published.pop("reason", None)
        published.pop("reviewedAt", None)
        atomic_json(receipt_path, published)
        return True
    except (OSError, json.JSONDecodeError, PreparationError, ValueError):
        return False


def publish_verified_pair(outputs, staged, payload, existing, verify_inputs) -> None:
    """Publish a verified generation; keep failure state until publication succeeds."""
    audio_path, report_path, receipt_path = outputs
    publish_generation((audio_path, report_path, receipt_path), staged, payload, existing,
                       verify_inputs, output_root=OUTPUT_ROOT)
    safe_unlink(attempt_path(receipt_path))


def prepare_locked_pair(video_arg: Path, companion_arg: Path, minimum_confidence: float, force: bool, run, manual_warp: bool = False) -> str:
    video = resolve_input(video_arg, tuple(mapping[1] for mapping in MAPPINGS))
    companion_source = resolve_input(companion_arg, tuple(mapping[4] for mapping in MAPPINGS))
    audio_path, receipt_path, report_path, source_path = output_paths(video)
    source_stat, companion_stat = video.stat(), companion_source.stat()
    def verify_inputs() -> None:
        require_same_inputs(video, source_stat, companion_source, companion_stat)

    proof = pair_generation(source_stat, companion_stat)
    existing = read_bounded_receipt(receipt_path)
    if existing and not force:
        if matching_ready_audio(receipt_path, existing, source_path, proof):
            return "skipped-ready"
        if (existing.get("state") == "review-required" and existing.get("sourcePath") == source_path
                and existing.get("pairGeneration") == proof):
            return "skipped-review"

    job_id = f"{video.stem[:80]}-{uuid.uuid4().hex}"
    job = WORK_ROOT / job_id
    job.mkdir(parents=True, exist_ok=False)
    staged_report = job / "report.json"
    staged_audio = job / "audio.mka"
    report_state: list[dict[str, object] | None] = [None]
    source_hash = None
    auto_warp = os.environ.get("HEARALONG_ENABLE_AUTO_WARP") == "1"
    allow_warp = manual_warp or auto_warp
    percent = None
    try:
        selection = requested_track()
        try:
            video_duration = media_duration(video)
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            raise PreparationDeferred("The primary media timeline could not be read.") from error
        try:
            companion_details = probe(companion_source)
            companion_duration = float(companion_details.get("format", {}).get("duration", 0))
        except (OSError, ValueError, subprocess.SubprocessError) as error:
            raise PreparationDeferred("The companion media timeline could not be read.") from error
        if force and promote_verified_review(existing, (audio_path, report_path, receipt_path, source_path),
                                             (video, companion_source), selection, minimum_confidence,
                                             (video_duration, companion_duration), verify_inputs):
            return "promoted-ready"
        output_capacity(audio_path, report_path, existing, output_root=OUTPUT_ROOT)
        try:
            percent = ending_rule(ENDING_POLICY_PATH, source_path)
        except (OSError, ValueError) as error:
            raise PreparationDeferred(f"Invalid ending policy: {error}") from error
        source_hash = hash_file(video)
        companion_hash = hash_file(companion_source)
        verify_inputs()
        companion_stream = (require_english_ad(companion_details) if selection == Track()
                            else select_track(companion_details, selection))
        analysis_command = [
            ENGINE_COMMAND, "analyze", str(video), str(companion_source),
            "--report", str(staged_report),
            "--ad-stream", str(companion_stream["index"]),
            "--device", "cpu",
            "--mode", analysis_mode(manual_warp, auto_warp),
        ]
        engine_env = {**engine_environment(), "HEARALONG_PREPARATION_SCRATCH_DIR": str(job)}
        analyze = partial(run, env=engine_env)
        analyze_alignment(analyze, analysis_command, staged_report, None, report_state, minimum_confidence, video_duration, companion_duration, allow_warp, percent)
        report = report_state[0]
        if report is None:
            raise PreparationError("No validated timing report was produced.")
        if report.get("mode") == "warp" and not allow_warp:
            raise PreparationDeferred("Automatic warp is disabled; this pair needs warp alignment.")
        if not allow_warp:
            validate_linear_fingerprint(report)
        confidence = validate_alignment_report(report, minimum_confidence, video_duration, companion_duration, percent)
        cutoff = ending_cutoff(report, substantial_unmatched_spans(report), video_duration, companion_duration, percent)
        render_audio(analyze, companion_source, companion_stream, staged_report, video_duration, staged_audio, allow_warp, cutoff, selection)
        audio_hash = hash_file(staged_audio)
        verify_inputs()
        payload = {
            "version": 1,
            "state": "ready",
            "sourcePath": source_path,
            "streamTitle": selection.title,
            "preparationTrack": vars(selection),
            "confidence": confidence,
            "videoDurationSeconds": video_duration,
            "adSourceDurationSeconds": companion_duration,
            **({"verifiedThroughSeconds": cutoff, **rule_fields(percent)} if cutoff is not None else {}),
            "adsyncRevision": PREPARATION_ENGINE_REVISION,
            "sourceSha256": source_hash,
            "sourceSize": str(source_stat.st_size),
            "sourceMtimeNs": str(source_stat.st_mtime_ns),
            "adSourceSha256": companion_hash,
            "pairGeneration": pair_generation(source_stat, companion_stat),
            "audioSha256": audio_hash,
            "generatedAt": utc_now(),
        }
        publish_verified_pair((audio_path, report_path, receipt_path), (staged_audio, staged_report), payload, existing, verify_inputs)
        return "prepared"
    except (PreparationError, OSError, subprocess.SubprocessError, json.JSONDecodeError, ValueError) as error:
        preserve = (existing and existing.get("sourcePath") == source_path and ready_audio_path(receipt_path, existing)
                    and (source_hash is None or existing.get("sourceSha256") == source_hash))
        rejected_report = report_path.with_suffix(".attempt.json")
        if staged_report.exists():
            atomic_copy(staged_report, rejected_report)
        # Report/schema/timeout/tool errors are not positive evidence of the wrong
        # edition. This release has no producer authorized to mark repairs eligible.
        review_receipt(attempt_path(receipt_path) if preserve else receipt_path, source_path, companion_source, str(error),
                       rejected_report, report_state[0], percent, pair_generation(source_stat, companion_stat),
                       revision=PREPARATION_ENGINE_REVISION, local_retry_eligible=retryable_failure(error))
        raise PreparationError(str(error)) from error
    finally:
        shutil.rmtree(job)


def discover_pairs() -> list[tuple[Path, Path]]:
    return mapped_pairs(MAPPINGS)


def audit_ready_receipts(minimum_confidence: float) -> tuple[int, int]:
    checked = 0
    reclassified = 0
    durations: dict[str, tuple[float, float]] = {}
    for video, companion_source in discover_pairs():
        try:
            source_path, _, _ = canonical_source(video)
            durations[source_path] = (media_duration(video), media_duration(companion_source))
        except (OSError, PreparationError, subprocess.SubprocessError, ValueError):
            continue
    for receipt_path in OUTPUT_ROOT.rglob("*.hearalong.json"):
        receipt = read_bounded_receipt(receipt_path)
        if not receipt or receipt.get("state") != "ready":
            continue
        checked += 1
        report_path = receipt_asset(receipt_path, receipt.get("reportFile")) or receipt_path.with_name(receipt_path.name.replace(".hearalong.json", ".adsync-report.json"))
        try:
            report = json.loads(report_path.read_text(encoding="utf-8"))
            pair_durations = durations.get(str(receipt.get("sourcePath")))
            validate_alignment_report(
                report,
                minimum_confidence,
                pair_durations[0] if pair_durations else receipt.get("videoDurationSeconds"),
                pair_durations[1] if pair_durations else receipt.get("adSourceDurationSeconds"),
                receipt_rule(receipt),
            )
        except (OSError, json.JSONDecodeError, PreparationError, ValueError) as error:
            receipt["state"] = "review-required"
            receipt["reason"] = str(error)
            receipt["reviewedAt"] = utc_now()
            atomic_json(receipt_path, receipt)
            reclassified += 1
    return checked, reclassified


def main() -> int:
    Path(os.environ.get("TMPDIR", "/tmp")).mkdir(parents=True, exist_ok=True)
    parser = argparse.ArgumentParser(description=__doc__)
    subparsers = parser.add_subparsers(dest="command", required=True)
    scan = subparsers.add_parser("scan", help="List discoverable primary and companion pairs without processing")
    scan.add_argument("--json", action="store_true")
    prepare = subparsers.add_parser("prepare", help="Prepare one explicit primary and companion pair")
    prepare.add_argument("video", type=Path)
    prepare.add_argument("companion_source", type=Path)
    prepare.add_argument("--minimum-confidence", type=float, default=configured_minimum_confidence())
    prepare.add_argument("--force", action="store_true")
    prepare.add_argument("--warp", action="store_true", help="Explicitly validate and render warp for this one pair")
    backfill = subparsers.add_parser("backfill", help="Prepare every discoverable overlay pair sequentially")
    backfill.add_argument("--minimum-confidence", type=float, default=configured_minimum_confidence())
    backfill.add_argument("--limit", type=int)
    backfill.add_argument("--force", action="store_true")
    backfill.add_argument("--retry-review", action="store_true", help="Retry only pairs currently marked review-required")
    audit = subparsers.add_parser("audit", help="Recheck ready receipts against the current safety policy")
    audit.add_argument("--minimum-confidence", type=float, default=configured_minimum_confidence())
    args = parser.parse_args()

    pairs = discover_pairs()
    if args.command == "scan":
        rows = [{"video": str(video), "adSource": str(ad)} for video, ad in pairs]
        print(json.dumps(rows, indent=2) if args.json else "\n".join(f"{row['video']} <- {row['adSource']}" for row in rows))
        return 0
    if args.command == "prepare":
        try:
            print(prepare_pair(args.video, args.companion_source, args.minimum_confidence, args.force or args.warp, args.warp))
            return 0
        except PreparationError as error:
            print(f"review-required: {error}", file=sys.stderr)
            return 1
    if args.command == "audit":
        checked, reclassified = audit_ready_receipts(args.minimum_confidence)
        print(json.dumps({"checked": checked, "reclassified": reclassified}))
        return 1 if reclassified else 0

    selected = pairs[: args.limit] if args.limit is not None else pairs
    failed = 0
    for index, (video, companion_source) in enumerate(selected, start=1):
        print(f"[{index}/{len(selected)}] {video}", flush=True)
        retry = args.force
        if args.retry_review:
            _, receipt_path, _, _ = output_paths(video)
            current = read_bounded_receipt(receipt_path)
            if not current or current.get("state") != "review-required":
                print("skipped-not-review", flush=True)
                continue
            retry = True
        try:
            print(prepare_pair(video, companion_source, args.minimum_confidence, retry), flush=True)
        except PreparationError as error:
            failed += 1
            print(f"review-required: {error}", file=sys.stderr, flush=True)
    print(json.dumps({"discovered": len(pairs), "processed": len(selected), "reviewRequired": failed}))
    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
