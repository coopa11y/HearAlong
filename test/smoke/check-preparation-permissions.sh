#!/usr/bin/env bash
# Packaged roles, disposable project volumes only. No fixture provider or host media.
set -euo pipefail
cd -- "$(dirname -- "$0")/../.."

app=${HEARALONG_SMOKE_APP:-hearalong:test}
worker=${HEARALONG_SMOKE_WORKER:-hearalong-worker:test}
controller=${HEARALONG_SMOKE_CONTROLLER:-hearalong-controller:test}
endpoint=${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}
[[ "$endpoint" == unix://* ]] || { echo "Run the permission smoke check on a local Linux Docker engine." >&2; exit 1; }
docker image inspect "$app" "$worker" "$controller" >/dev/null

compose() {
  # Neither a host .env nor exported Compose settings may select volumes.
  env -i PATH="$PATH" HOME="$HOME" DOCKER_HOST="$endpoint" \
    HEARALONG_SMOKE_APP="$app" HEARALONG_SMOKE_WORKER="$worker" HEARALONG_SMOKE_CONTROLLER="$controller" \
    HEARALONG_ENV_FILE=.env.example HEARALONG_WORKER_UID="$uid" HEARALONG_WORKER_GID="$gid" \
    HEARALONG_PREPARATION_CPUS=1 MEDIA_NETWORK_NAME="$project-private" \
    MEDIA_PATH=fixture-primary COMPANION_MEDIA_PATH=fixture-companion OVERLAY_PATH=fixture-overlay \
    HEARALONG_ARR_SECRET_DIR=fixture-secrets \
    docker compose --env-file .env.example -p "$project" -f compose.example.yaml -f test/smoke/plugin-smoke.compose.yaml \
      --profile permission-test --profile media-preparation --profile arr-automation "$@"
}

run() {
  local service=$1 command=$2
  shift 2
  echo "$uid:$gid | $service | $operation"
  compose run -T --rm --no-deps --pull never --entrypoint "$command" "$service" "$@"
}

initialize() {
  operation="create fresh shared directories and synthetic sources"
  run permission-fixture node --input-type=module - "$uid" "$gid" <<'JS'
import { chownSync, chmodSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
const [uid, gid] = process.argv.slice(2).map(Number);
for (const [root, mode] of [["/state", 0o2750], ["/output", 0o2750], ["/control", 0o2770], ["/work", 0o700]]) {
  assert.deepEqual(readdirSync(root), [], "Expected a new fixture volume at " + root);
  // The next container may populate an empty named volume from its image,
  // restoring 1000:1000 and discarding setgid. Model pre-owned bind mounts.
  writeFileSync(root + "/.fixture-initialized", "", { flag: "wx", mode: 0o600 });
  chownSync(root, uid, root === "/work" ? gid : 1000);
  chmodSync(root, mode);
}
mkdirSync("/media/Library/Example", { recursive: true });
writeFileSync("/media/Library/Example/Title.mkv", "synthetic primary", { flag: "wx" });
writeFileSync("/fixture-secrets/fixture-only", "synthetic", { flag: "wx" });
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:a", "flac", "/media-companion/tone.mka"]);
JS

  operation="write /worker-policy without sharing /config"
  run hearalong node --input-type=module - <<'JS'
import { writeFileSync } from "node:fs";
import { SetupStore } from "./dist/setup/store.js";
const store = new SetupStore();
store.configuration.mediaPaths = [{ embyPath: "/media", containerPath: "/media", alignedAudioGroup: "Media", readable: true }];
await store.publishWorkerPolicy();
writeFileSync("/config/fixture-only", "synthetic", { mode: 0o600, flag: "wx" });
writeFileSync("/worker-policy/plugins.json", JSON.stringify({
  version: 1, installationId: "1".repeat(32), enabled: { preparation: true, arr: false },
}), { mode: 0o640, flag: "wx" });
JS
}

check_worker() {
  operation="publish /output, checkpoint /state, and read or acknowledge /control ($1)"
  run preparation-worker python - "$1" "$uid" "$gid" <<'PY'
import os, sys
from pathlib import Path
sys.path.insert(0, "/opt/hearalong")
import monitor, prepare
from output_budget import writer_batch
from plugin_runtime import plugin_enabled
from preparation_retry import RetryBatch

assert (os.getuid(), os.getgid()) == tuple(map(int, sys.argv[2:]))
for root, mode in (("/work", 0o700), ("/state", 0o2750), ("/output", 0o2750), ("/control", 0o2770)):
    info = Path(root).stat()
    actual = (info.st_uid, info.st_gid, info.st_mode & 0o7777)
    expected = (os.getuid(), os.getgid() if root == "/work" else 1000, mode)
    assert actual == expected, f"{root}: expected {expected[0]}:{expected[1]} {mode:04o}, got {actual[0]}:{actual[1]} {actual[2]:04o}"
assert not Path("/config/fixture-only").exists() and not Path("/secrets/fixture-only").exists()
assert plugin_enabled("preparation"), "Worker cannot read /worker-policy/plugins.json"
monitor.check_policy_permissions()
assert not prepare.mapping_error(prepare.MAPPINGS, monitor.CONFIG_PATH)
for root in ("/worker-policy", "/media", "/media-companion", "/overlay"):
    assert os.statvfs(root).f_flag & os.ST_RDONLY, f"{root} must be read-only"
source = Path("/media/Library/Example/Title.mkv")
audio, receipt, report, canonical = prepare.output_paths(source)
if sys.argv[1] == "publish":
    staged = Path("/media-companion/tone.mka")
    digest = prepare.hash_file(staged)
    staged_report = Path("/work/report.json")
    staged_report.write_text("{}")
    payload = dict(version=1, state="ready", sourcePath=canonical, streamTitle="Fixture",
                   confidence=1, adsyncRevision=prepare.PREPARATION_ENGINE_REVISION,
                   sourceSha256=prepare.hash_file(source), adSourceSha256=digest, audioSha256=digest,
                   generatedAt=prepare.utc_now(), sourceSize=str(source.stat().st_size),
                   sourceMtimeNs=str(source.stat().st_mtime_ns))
    with writer_batch(prepare.OUTPUT_ROOT):
        prepare.publish_generation((audio, report, receipt), (staged, staged_report), payload, None,
                                   lambda: source.stat(), output_root=prepare.OUTPUT_ROOT)
    monitor.checkpoint_state({"readyCount": 1, "records": {"/media/review.mkv": {"reviewRequired": True}}})
else:
    assert canonical in monitor.ready_receipt_sources(), "Worker lost the ready receipt after restart"
    state = monitor.load_state()
    pending = monitor.retry_requests()
    assert len(pending) == 1, "Worker cannot read the app's retry in /control"
    retry = RetryBatch(pending, state.setdefault("retryOutcomes", {}))
    retry.finish_missing()
    monitor.checkpoint_state(state)
    retry.acknowledge()
    assert not monitor.retry_requests(), "Worker cannot acknowledge /control retry"
PY
}

check_app() {
  operation="read nested receipt, decoder audio and status; verify retry ($1)"
  compose up --no-build --no-deps --pull never --force-recreate --wait --wait-timeout 40 hearalong-decoder
  compose exec -T hearalong-decoder node - <<'JS'
const fs = require("node:fs");
const assert = require("node:assert/strict");
for (const marker of ["/config/fixture-only", "/secrets/fixture-only", "/worker-policy/plugins.json"]) assert.ok(!fs.existsSync(marker), marker);
assert.throws(() => fs.writeFileSync("/mnt/Aligned_Audio/forbidden", ""), /EROFS|EACCES/);
JS
  run hearalong node --input-type=module - "$1" <<'JS'
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadAlignedAudioReceipt } from "./dist/receipts.js";
import { mediaProcess } from "./dist/media-transport.js";
import { hasPreparationIssue, issueId, queueAudioPreparationRetry, audioPreparationRetryOutcome } from "./dist/setup/preparation-status.js";
import { pendingIssueIds } from "./dist/setup/preparation-control.js";
assert.equal(process.getuid(), 1000);
assert.ok(!fs.existsSync("/secrets/fixture-only"));
for (const root of ["/mnt/Aligned_Audio", "/preparation-state"]) assert.throws(() => fs.writeFileSync(root + "/forbidden", ""), /EROFS|EACCES/);
const lookup = await loadAlignedAudioReceipt("/media/Library/Example/Title.mkv", "/mnt/Aligned_Audio", 0.9,
  [{ embyPath: "/media", containerPath: "/media", alignedAudioGroup: "Media", readable: true }]);
assert.equal(lookup.status, "ready", "App cannot verify /mnt/Aligned_Audio: " + lookup.reason);
const parts = [];
for await (const part of mediaProcess({ type: "probe", input: lookup.audioPath }, "", [], 10000)) parts.push(part);
assert.equal(JSON.parse(Buffer.concat(parts)).streams[0].codec_name, "flac", "Decoder cannot probe prepared audio");
const id = issueId("/media/review.mkv");
assert.ok(await hasPreparationIssue(id), "App cannot read /preparation-state/remediation.json");
if (process.argv[2] === "queue") {
  fs.writeFileSync("/config/revision", await queueAudioPreparationRetry(id));
  assert.ok((await pendingIssueIds()).has(id), "App cannot queue /preparation-control retry");
} else {
  assert.equal((await pendingIssueIds()).size, 0);
  assert.equal(await audioPreparationRetryOutcome(fs.readFileSync("/config/revision", "utf8")), "source-unavailable");
}
JS
}

check_readers() {
  operation="verify policy, mounted output and secret isolation"
  run hearalong-arr-controller python - <<'PY'
import os
from pathlib import Path
assert not Path("/config/fixture-only").exists()
assert Path("/secrets/fixture-only").read_text() == "synthetic"
for root in ("/worker-policy", "/output", "/secrets"):
    assert os.statvfs(root).f_flag & os.ST_RDONLY, f"{root} must be read-only"
assert Path("/worker-policy/policy.json").read_bytes()
assert next(Path("/output").rglob("*.mka")).read_bytes()
PY
  operation="check supplemental group and tool-created directories"
  run preparation-tools python - <<'PY'
import os
from pathlib import Path
assert 1000 in {os.getgid(), *os.getgroups()}, "preparation-tools needs supplemental group 1000"
assert not Path("/config/fixture-only").exists() and not Path("/secrets/fixture-only").exists()
for root in ("/output", "/state", "/work"):
    directory = Path(root, "tool", "nested")
    directory.mkdir(mode=0o750, parents=True)
    if root != "/work":
        assert directory.stat().st_gid == 1000, f"{root} needs setgid on shared directories"
PY
}

check_identity() (
  uid=$1 gid=$2
  project="hearalong-permissions-$(node -p 'require("node:crypto").randomBytes(8).toString("hex")')"
  trap 'compose down --volumes' EXIT
  initialize
  check_worker publish
  check_app queue
  check_readers
  check_worker restart
  check_app restart
  echo "$uid:$gid permission checks passed"
)

check_identity 1000 1000
check_identity 99 100
