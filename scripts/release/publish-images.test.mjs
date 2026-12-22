import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const publisher = new URL("publish-images.sh", import.meta.url);
const root = new URL("../../", import.meta.url);
const version = "1.0.0";
const revision = "d".repeat(40);
const source = "https://github.com/example/HearAlong";
const tag = `v${version}-build-123-2`;
const digest = character => `sha256:${character.repeat(64)}`;
test(
  "publisher tags each tested image with its own configured package and records the pushed digests",
  { skip: process.platform !== "linux" },
  () => {
    const directory = mkdtempSync(path.join(tmpdir(), "hearalong-publish-test-"));
    try {
      mkdirSync(path.join(directory, "scripts/release"), { recursive: true });
      mkdirSync(path.join(directory, "ops/preparation"), { recursive: true });
      copyFileSync(
        new URL("image-release.mjs", import.meta.url),
        path.join(directory, "scripts/release/image-release.mjs"),
      );
      copyFileSync(
        new URL("ops/preparation/engine-revision.txt", root),
        path.join(directory, "ops/preparation/engine-revision.txt"),
      );
      const log = path.join(directory, "docker.log");
      const summary = path.join(directory, "summary.md");
      writeFileSync(
        path.join(directory, "docker"),
        `#!/bin/sh
set -eu
case "$1" in
  image) test "$2" = inspect; printf '%s\\n' "$MOCK_LABELS" ;;
  tag) printf '%s %s\\n' "$2" "$3" >> "$MOCK_DOCKER_LOG" ;;
  push)
    case "$2" in
      */app-package:*) digest='${digest("a")}' ;;
      */worker-package:*) digest='${digest("b")}' ;;
      */independent-controller:*) digest='${digest("c")}' ;;
      *) exit 4 ;;
    esac
    printf 'mock: digest: %s size: 10\\n' "$digest"
    ;;
  *) exit 5 ;;
esac
`,
        { mode: 0o700 },
      );
      const env = {
        ...process.env,
        PATH: directory + path.delimiter + process.env.PATH,
        BASH_ENV: "",
        ENV: "",
        GITHUB_SHA: revision,
        GITHUB_RUN_ID: "123",
        GITHUB_RUN_ATTEMPT: "2",
        GITHUB_STEP_SUMMARY: summary,
        EXPECTED_VERSION: version,
        EXPECTED_SOURCE: source,
        MOCK_DOCKER_LOG: log,
        MOCK_LABELS: JSON.stringify({
          "org.opencontainers.image.version": version,
          "org.opencontainers.image.revision": revision,
          "org.opencontainers.image.source": source,
        }),
        APP: "ghcr.io/test-owner/app-package",
        WORKER: "ghcr.io/test-owner/worker-package",
        CONTROLLER: "ghcr.io/test-owner/independent-controller",
      };
      const run = spawnSync("bash", [fileURLToPath(publisher)], { cwd: directory, env, encoding: "utf8" });
      assert.equal(run.status, 0, run.stderr);
      assert.deepEqual(readFileSync(log, "utf8").trim().split("\n"), [
        `hearalong:test ${env.APP}:${tag}`,
        `hearalong-controller:test ${env.CONTROLLER}:${tag}`,
        `hearalong-worker:test ${env.WORKER}:${tag}`,
      ]);
      const pins = JSON.parse(readFileSync(path.join(directory, "image-pins.json"), "utf8"));
      assert.equal(pins.commit, revision);
      assert.equal(pins.version, version);
      assert.equal(pins.app.image, `${env.APP}@${digest("a")}`);
      assert.equal(pins.worker.image, `${env.WORKER}@${digest("b")}`);
      assert.equal(
        pins.worker.engineOriginCommit,
        readFileSync(path.join(directory, "ops/preparation/engine-revision.txt"), "utf8").trim(),
      );
      assert.equal(pins.controller.image, `${env.CONTROLLER}@${digest("c")}`);
      assert.ok(readFileSync(summary, "utf8").includes(pins.controller.image));
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  },
);
