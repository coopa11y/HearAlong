import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");
const version = JSON.parse(source("package.json")).version;

test("release notes, workspace packages and local images identify the same release", () => {
  for (const workspace of ["apps/server", "apps/web", "packages/shared"]) {
    assert.equal(JSON.parse(source(workspace + "/package.json")).version, version, workspace);
  }
  for (const file of ["Dockerfile", "ops/preparation/Dockerfile", "ops/preparation/Controller.Dockerfile"]) {
    assert.equal(source(file).match(/^ARG VERSION=(\S+)/m)?.[1], version, file);
  }

  const defaults = [...source("compose.example.yaml").matchAll(/\$\{HEARALONG_VERSION:-([^}]+)\}/g)];
  assert.ok(defaults.length, "Missing Compose version defaults");
  for (const match of defaults) assert.equal(match[1], version, "Compose image or build argument");

  assert.equal(source("CHANGELOG.md").match(/^## (\d+\.\d+\.\d+\S*)/m)?.[1], version, "Latest changelog entry");
  const install = source("docs/getting-started.md");
  if (version.includes("-")) {
    assert.ok(install.includes(`**Testing ${version}:**`), "Candidate source instructions");
    assert.match(install, /git clone --branch v\d+\.\d+\.\d+ /, "Stable install example");
  } else {
    assert.ok(install.includes("git clone --branch v" + version + " "), "Install example");
    assert.doesNotMatch(install, /\*\*Testing \d+\.\d+\.\d+-/, "Remove candidate-only instructions");
  }
});

test("the development, CI and container Node versions match", () => {
  const runtime = source(".nvmrc").trim();
  assert.match(runtime, /^\d+\.\d+\.\d+$/);
  assert.equal(source("mise.toml").match(/^node = "([^"]+)"/m)?.[1], runtime);
  const image = source("Dockerfile").match(/nodejs-(\d+)=(\d+\.\d+\.\d+)-r\d+/);
  assert.equal(image?.[1], runtime.split(".")[0]);
  assert.equal(image?.[2], runtime);
});
