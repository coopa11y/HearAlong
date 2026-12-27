import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { withManifest } from "./check-compose-environment.mjs";
import { requireActivePlugins, requirePinnedImages, startPinnedCompose } from "./pinned-compose.mjs";

const version = "1.2.0-rc.1";
const role = char => ({ image: `example.invalid/${char}@sha256:${char.repeat(64)}`, version });
const manifest = { version, commit: "a".repeat(40), app: role("a"), worker: role("b"), controller: role("c") };
const core = ["hearalong", "hearalong-decoder"];
const worker = "preparation-worker";
const controller = "hearalong-arr-controller";
const all = [...core, worker, controller];
const service = ({ image }) => ({ image, pull_policy: "never" });
const services = {
  hearalong: service(manifest.app),
  "hearalong-decoder": service(manifest.app),
  [worker]: service(manifest.worker),
  [controller]: service(manifest.controller),
};

test("core needs only the app pin in Compose, not the other images locally", () => {
  const selected = Object.fromEntries(core.map(name => [name, services[name]]));
  requirePinnedImages({ services: selected }, core, manifest);
  requireActivePlugins("site", core, core);
  requirePinnedImages({ services }, all, manifest);
  requireActivePlugins("site", all, all);
});

test("each service must match its role and digest in one complete release", () => {
  const swapped = { ...services, [worker]: services[controller], [controller]: services[worker] };
  assert.throws(() => requirePinnedImages({ services: swapped }, all, manifest), /exact worker image/);
  const old = { ...services, "hearalong-decoder": service(role("d")) };
  assert.throws(() => requirePinnedImages({ services: old }, core, manifest), /exact app image/);
  for (const invalid of [
    undefined,
    { ...manifest, commit: "unknown" },
    { ...manifest, worker: undefined },
    { ...manifest, worker: manifest.app },
    { ...manifest, controller: { ...manifest.controller, version: "2.0.0" } },
  ]) {
    assert.throws(() => requirePinnedImages({ services }, all, invalid), /release manifest/);
  }
});

test("an upgrade must account for the whole active project, including hidden profiles", () => {
  assert.throws(() => requireActivePlugins("site", core, [worker]), /--preparation/);
  assert.throws(() => requireActivePlugins("site", [...core, worker], all), /--controller/);
  assert.throws(() => requireActivePlugins("site", all, ["preparation-tools"]), /manual preparation/);
  requireActivePlugins("site", [...core, controller], [controller]);
  requireActivePlugins("site", core, []);
});

const site = ["--project-name", "site", "--env-file", "custom.env", "--compose-file", "split.yaml"];
const plugins = ["--preparation", "--controller"];

function upgrade({
  running = all,
  selected = plugins,
  config = services,
  mixed,
  legacy,
  unlabelled,
  inaccessible,
} = {}) {
  const target = legacy ? "1.1.0" : version;
  const candidate = { ...manifest, version: target };
  for (const key of ["app", "worker", "controller"]) candidate[key] = { ...manifest[key], version: target };
  const inspected = [];
  const started = [];
  let compose;
  function docker(command, args, options) {
    assert.equal(command, "docker");
    if (args[0] === "image") {
      const image = args.at(-1);
      inspected.push(image);
      const labels = {
        "org.opencontainers.image.version": target,
        "org.opencontainers.image.revision": manifest.commit,
      };
      if (!legacy && !unlabelled)
        labels["io.hearalong.build"] = mixed && image === manifest.worker.image ? "92-1" : "92-2";
      return { status: 0, stdout: JSON.stringify(labels) };
    }
    if (args[0] === "ps") {
      assert.ok(args.includes("label=com.docker.compose.project=site"));
      assert.ok(args.includes('{{.Label "com.docker.compose.service"}}'));
      return { status: inaccessible ? 1 : 0, stdout: running.join("\n") };
    }
    assert.equal(args[0], "compose");
    assert.equal(options.env.HEARALONG_SELECTED_ENV_FILE, resolve("custom.env"));
    if (args.includes("config")) {
      compose = args.slice(0, args.indexOf("config"));
      assert.deepEqual(compose.slice(1, 9), [
        "--project-name",
        "site",
        "--env-file",
        resolve("custom.env"),
        "-f",
        "compose.example.yaml",
        "-f",
        "split.yaml",
      ]);
      return { status: 0, stdout: JSON.stringify({ name: "site", services: config }) };
    }
    assert.deepEqual(args.slice(0, compose.length + 3), [...compose, "up", "-d", "--no-build"]);
    started.push(args.slice(compose.length + 3));
    return { status: 0 };
  }
  function launch() {
    withManifest(candidate, file => startPinnedCompose([...site, "--manifest", file, ...selected], docker));
  }
  return { launch, inspected, started };
}

test("the launcher inspects the candidate, then upgrades exactly the project's services", () => {
  const full = upgrade();
  full.launch();
  assert.deepEqual(full.inspected, [manifest.app.image, manifest.worker.image, manifest.controller.image]);
  assert.deepEqual(full.started, [all]);
  const oldCore = upgrade({ running: core, selected: [], legacy: true });
  oldCore.launch();
  assert.deepEqual(oldCore.inspected, [manifest.app.image]);
  assert.deepEqual(oldCore.started, [core]);
  const preflight = upgrade({ selected: [...plugins, "--preflight"] });
  preflight.launch();
  assert.deepEqual(preflight.inspected, full.inspected);
  assert.deepEqual(preflight.started, []);
});

test("a failed project, role or build check never calls Compose up", () => {
  const swapped = { ...services, [worker]: services[controller], [controller]: services[worker] };
  for (const [options, error] of [
    [{ config: swapped }, /exact worker image/],
    [{ mixed: true }, /different build/],
    [{ unlabelled: true }, /missing its io\.hearalong\.build label/],
    [{ unlabelled: true, selected: [], running: core }, /missing its io\.hearalong\.build label/],
    [{ inaccessible: true }, /Cannot list active services/],
    [{ selected: ["--controller"] }, /--preparation/],
    [{ selected: ["--preparation"] }, /--controller/],
  ]) {
    const attempt = upgrade(options);
    assert.throws(attempt.launch, error);
    assert.deepEqual(attempt.started, []);
  }
});
