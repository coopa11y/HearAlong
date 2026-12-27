import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test(
  "release publishing requires an annotated tag at the exact source commit",
  { skip: process.platform !== "linux" },
  () => {
    const directory = mkdtempSync(path.join(tmpdir(), "hearalong-release-tag-"));
    try {
      const git = (...args) =>
        execFileSync("git", args, { cwd: directory, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
      git("init", "--quiet", "-b", "main");
      git("remote", "add", "origin", directory);
      git(
        "-c",
        "user.name=Release fixture",
        "-c",
        "user.email=release@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "Fixture",
      );
      const commit = git("rev-parse", "HEAD");
      git("tag", "v1.0.1");
      git(
        "-c",
        "user.name=Release fixture",
        "-c",
        "user.email=release@example.invalid",
        "-c",
        "tag.gpgsign=false",
        "tag",
        "-a",
        "v1.0.0",
        "-m",
        "Fixture release",
      );
      const verify = (version, sha = commit) =>
        spawnSync("bash", [fileURLToPath(new URL("verify-release-tag.sh", import.meta.url))], {
          cwd: directory,
          env: { ...process.env, EXPECTED_VERSION: version, GITHUB_SHA: sha },
          encoding: "utf8",
        });
      const correct = verify("1.0.0");
      assert.equal(correct.status, 0, correct.stderr);
      assert.equal(verify("1.0.0", "9".repeat(40)).status, 1);
      assert.equal(verify("1.0.1").status, 1);
      assert.equal(verify("1.0.2").status, 1);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
