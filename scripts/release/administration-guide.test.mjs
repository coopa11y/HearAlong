import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const guide = name => readFileSync(new URL(`../../docs/${name}.md`, import.meta.url), "utf8").replaceAll("\r", "");
const admin = guide("administration");
const selection = admin.split("## Health and logs")[0];
const arrays = name =>
  Array.from(selection.matchAll(new RegExp(`^${name}=\\(([^)]+)\\)`, "gm")), match => match[1].trim().split(/\s+/));
const core = ["hearalong", "hearalong-decoder"];
const full = [...core, "preparation-worker", "hearalong-arr-controller"];
const image = id => `example.invalid/${id}@sha256:${id.repeat(64)}`;

test("maintenance, recovery and Arr commands keep the deployment selection", () => {
  const operations = admin.slice(selection.length).split("## Remove HearAlong")[0];
  for (const text of [operations, guide("arr-integration"), guide("plugins")]) {
    assert.doesNotMatch(text, /^\s*(?:docker compose\b|compose=)/m);
    assert.ok(text.includes('"${compose[@]}"'));
    assert.ok(text.includes('"${pinned[@]}"'));
  }
  assert.ok(operations.includes('"${compose[@]}" run --rm --no-deps -T hearalong node dist/check-folders.js'));
  assert.ok(operations.includes('recovery=( "${compose[@]}" run'));
  assert.deepEqual(arrays("services"), [core, full]);
  assert.deepEqual(arrays("pinned")[1].slice(2), [
    "--project-name",
    "den",
    "--env-file",
    "site.env",
    "--compose-file",
    "examples/docker/split-libraries.yaml",
    "--preparation",
    "--controller",
  ]);
});

function fixture(directory, custom) {
  mkdirSync(join(directory, "examples/docker"), { recursive: true });
  const files = ["split-libraries", "pinned-images", "pinned-worker", "pinned-controller"];
  for (const file of ["compose.example.yaml", ...files.map(name => `examples/docker/${name}.yaml`)]) {
    copyFileSync(new URL(`../../${file}`, import.meta.url), join(directory, file));
  }
  const selected = join(directory, custom ? "site.env" : ".env");
  const contents = [
    "ADMIN_GUIDE_MARKER=selected",
    "HEARALONG_APP_IMAGE=" + image("a"),
    "HEARALONG_WORKER_IMAGE=" + image("b"),
    "HEARALONG_CONTROLLER_IMAGE=" + image("c"),
    "MOVIES_HOST_PATH=/sample/movies",
    "TV_HOST_PATH=/sample/tv",
    "COMPANION_MOVIES_HOST_PATH=/sample/alternate-movies",
    "COMPANION_TV_HOST_PATH=/sample/alternate-tv",
    "PROVIDER_MOVIES_PATH=/provider/movies",
    "PROVIDER_TV_PATH=/provider/tv",
  ];
  writeFileSync(selected, contents.join("\n") + "\n");
  const env = { PATH: process.env.PATH, HOME: process.env.HOME };
  if (custom) {
    assert.ok(selection.includes('export HEARALONG_SELECTED_ENV_FILE="$PWD/site.env"'));
    env.HEARALONG_SELECTED_ENV_FILE = selected;
  }
  return env;
}

// Read only the literal option lists. Never execute shell commands from Markdown.
function resolveExample(directory, env, { custom, pinned }) {
  const [docker, compose, ...options] = arrays("compose")[Number(custom)];
  assert.deepEqual([docker, compose], ["docker", "compose"]);
  if (pinned)
    options.push(
      ...arrays("compose\\+")
        .slice(0, custom ? 3 : 1)
        .flat(),
    );
  for (let i = 0; i < options.length; i += 2) {
    assert.ok(["--project-name", "--env-file", "-f", "--profile"].includes(options[i]));
    assert.match(options[i + 1], /^[a-z.][a-z./-]*$/);
  }
  const config = spawnSync("docker", ["compose", ...options, "config", "--format", "json"], {
    cwd: directory,
    encoding: "utf8",
    env,
  });
  assert.equal(config.status, 0, config.stderr);
  return JSON.parse(config.stdout);
}

function checkServices(services, custom, pinned) {
  const expected = custom ? [...full, "preparation-tools"] : [...core];
  assert.deepEqual(Object.keys(services).sort(), expected.sort());
  for (const [key, service] of Object.entries(services)) {
    const part = key.startsWith("preparation-") ? "b" : key.endsWith("-controller") ? "c" : "a";
    if (pinned) assert.equal(service.image, image(part));
    assert.equal(Boolean(service.build), !pinned);
    if (custom) assert.ok(service.volumes.some(v => v.target === "/library-movies" && v.read_only));
  }
  assert.equal(services.hearalong.environment.ADMIN_GUIDE_MARKER, "selected");
}

test(
  "source and pinned guide examples resolve the right services, images and restore volume",
  { skip: process.platform !== "linux" },
  () => {
    for (const custom of [false, true]) {
      const directory = mkdtempSync(join(tmpdir(), "hearalong-guide-"));
      try {
        const env = fixture(directory, custom);
        for (const pinned of [false, true]) {
          const { name, services } = resolveExample(directory, env, { custom, pinned });
          if (custom) assert.equal(name, "den");
          checkServices(services, custom, pinned);
          const config = app => app.volumes.find(volume => volume.target === "/config").source;
          assert.equal(config(services.hearalong), "hearalong-config");
          const restore = { ...env, HEARALONG_CONFIG_PATH: join(directory, "restored") };
          const restored = resolveExample(directory, restore, { custom, pinned });
          assert.equal(config(restored.services.hearalong), restore.HEARALONG_CONFIG_PATH);
          assert.equal(restored.name, name);
        }
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    }
  },
);
