import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const entropy = () => randomBytes(18).toString("hex");
const project = `hearalong-plugin-smoke-${entropy().slice(0, 10)}`;
const parentEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([key]) => !/^(?:HEARALONG_|COMPOSE_|ADSYNC_|(?:PRIMARY|COMPANION|AD)_(?:SONARR|RADARR)_)/i.test(key),
  ),
);

function docker(args, env = parentEnv) {
  const result = spawnSync("docker", args, { cwd, env, encoding: "utf8", timeout: 90_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Docker command failed (${result.status}): ${result.stderr.trim()}`);
  return result.stdout.trim();
}

async function until(label, probe, budget = 40_000) {
  const deadline = Date.now() + budget;
  let error;
  while (Date.now() < deadline) {
    try {
      if (await probe()) return;
    } catch (reason) {
      error = reason;
    }
    await pause(300);
  }
  throw new Error(`Timed out: ${label}.${error ? ` ${error.message}` : ""}`);
}

function ownerClient(readOrigin) {
  let cookie = "";
  return async (method, route, body, expected = 200) => {
    const origin = readOrigin();
    const reply = await fetch(origin + route, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
      headers: {
        Origin: origin,
        ...(cookie && { Cookie: cookie }),
        ...(body && { "Content-Type": "application/json" }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    const nextCookie = reply.headers.get("set-cookie");
    if (nextCookie) cookie = nextCookie.split(";")[0];
    if (reply.status !== expected) {
      await reply.body?.cancel();
      throw new Error(`${method} ${route} returned ${reply.status}; expected ${expected}.`);
    }
    const result = await reply.text();
    return result && JSON.parse(result);
  };
}

async function run() {
  const endpoint = parentEnv.DOCKER_HOST || docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"]);
  assert.match(endpoint, /^(?:npipe|unix):\/\//, "Plugin smoke test requires a local Docker engine.");
  const workspace = await mkdtemp(join(tmpdir(), `${project}-`));
  const assets = ["primary", "companion", "overlay", "arr-secrets"].map(name => join(workspace, name));
  const env = {
    ...parentEnv,
    HEARALONG_SMOKE_APP: process.env.HEARALONG_SMOKE_APP ?? "hearalong:test",
    HEARALONG_SMOKE_WORKER: process.env.HEARALONG_SMOKE_WORKER ?? "hearalong-worker:test",
    HEARALONG_SMOKE_CONTROLLER: process.env.HEARALONG_SMOKE_CONTROLLER ?? "hearalong-controller:test",
    HEARALONG_ENV_FILE: ".env.example",
    HEARALONG_PORT: "0",
    HEARALONG_BIND_IP: "127.0.0.1",
    MEDIA_NETWORK_NAME: `${project}-media`,
    MEDIA_PATH: assets[0],
    COMPANION_MEDIA_PATH: assets[1],
    OVERLAY_PATH: assets[2],
    HEARALONG_ARR_SECRET_DIR: assets[3],
    ALIGNED_AUDIO_PATH: "aligned-audio",
    BROWSER_AUDIO_PATH: "browser-audio",
  };
  const args = [
    "compose",
    "--env-file",
    ".env.example",
    "-f",
    "compose.example.yaml",
    "-f",
    "test/smoke/plugin-smoke.compose.yaml",
    "-p",
    project,
  ];
  const compose = (...commands) => docker([...args, ...commands], env);
  const start = (...services) => compose("up", "-d", "--no-build", "--pull", "never", ...services);
  const controller = "hearalong-arr-controller";
  const worker = "preparation-worker";
  const created = [];
  try {
    for (const asset of assets) {
      await mkdir(asset);
      created.push(asset);
    }
    start("hearalong");
    const publishedOrigin = () => `http://${compose("port", "hearalong", "3000")}`;
    let origin = publishedOrigin();
    const client = ownerClient(() => origin);
    await until("app and decoder health", () => client("GET", "/api/health"));
    assert.deepEqual(compose("ps", "--services", "--filter", "status=running").split(/\s+/).sort(), [
      "hearalong",
      "hearalong-decoder",
    ]);
    const expectedNode = (await readFile(join(cwd, ".nvmrc"), "utf8")).trim();
    for (const service of ["hearalong", "hearalong-decoder"]) {
      const runtime = JSON.parse(
        compose(
          "exec",
          "-T",
          service,
          "node",
          "-p",
          "JSON.stringify({ node: process.versions.node, openssl: process.versions.openssl })",
        ),
      );
      assert.equal(runtime.node, expectedNode, `${service} Node version`);
      console.log(`${service}: Node ${runtime.node}, OpenSSL ${runtime.openssl}`);
    }
    await client("POST", "/api/setup/unlock", {
      code: compose("exec", "-T", "hearalong", "cat", "/config/setup-code"),
    });
    await client("POST", "/api/setup/security", { ownerName: "Plugin Smoke Owner", password: entropy() });
    await client("POST", "/api/setup/media", {
      mappings: [{ embyPath: "/fixture", containerPath: "/media", alignedAudioGroup: "Media" }],
    });

    const settings = () => client("GET", "/api/setup/plugins");
    const plugin = async role => (await settings()).plugins.find(item => item.capability === role);
    const toggle = (role, enabled, expected) => client("PUT", `/api/setup/plugins/${role}`, { enabled }, expected);
    assert.equal((await settings()).policyAvailable, true);
    assert.equal((await plugin("preparation")).connection, "missing");
    assert.match((await toggle("preparation", true, 409)).error, /compatible plugin/);

    env.HEARALONG_SMOKE_CONTROLLER_POLICY_VOLUME = "wrong-worker-policy";
    start(controller);
    await until(
      "controller rejected with wrong mount",
      async () => (await plugin("arr")).connection === "incompatible",
    );
    assert.match((await toggle("arr", true, 409)).error, /compatible plugin/);
    delete env.HEARALONG_SMOKE_CONTROLLER_POLICY_VOLUME;
    start(controller, worker);
    await until("both plugins report the installation policy", async () =>
      (await settings()).plugins.every(item => item.connection === "ready" && !item.enabled),
    );
    for (const [service, state] of [
      [controller, "automation.json"],
      [worker, "remediation.json"],
    ]) {
      assert.equal(
        compose(
          "exec",
          "-T",
          service,
          "python",
          "-c",
          "import pathlib,sys; print(pathlib.Path('/state',sys.argv[1]).exists())",
          state,
        ),
        "False",
      );
    }
    await toggle("preparation", true);
    assert.equal((await plugin("arr")).enabled, false);
    await toggle("arr", true);
    await until(
      "enabled controller exposes connection settings",
      async () =>
        (await client("GET", "/api/setup/arr-connections")).editable &&
        compose("logs", controller).includes('"disabled": 0'),
    );
    const preferences = { minimumConfidence: 0.93, preparationTrack: { language: "spa", kind: "standard" } };
    await client("PUT", "/api/setup/plugins/preparation/settings", preferences);
    const policy = JSON.parse(compose("exec", "-T", worker, "cat", "/worker-policy/policy.json"));
    assert.deepEqual(policy.preparation.track, preferences.preparationTrack);
    assert.equal(policy.preparation.minimumConfidence, preferences.minimumConfidence);
    assert.equal(policy.preparation.mappingError, undefined);
    assert.equal(policy.preparation.mappings[0].normalPath, "/media");
    assert.equal(policy.preparation.mappings[0].outputGroup, "Media");
    const search = await client("GET", "/api/setup/companion-search");
    assert.deepEqual(search, { enabled: false, accepting: false, reason: "disabled", requests: [] });

    compose("restart", "hearalong");
    origin = publishedOrigin();
    await until("both approvals restored after restart", async () =>
      (await settings()).plugins.every(item => item.enabled),
    );
    await toggle("arr", false);
    assert.equal((await plugin("preparation")).enabled, true);
    assert.equal((await client("GET", "/api/setup/arr-connections")).editable, false);
    await until("controller pauses new work", () =>
      compose("logs", "--tail", "4", controller).includes('"disabled": 1'),
    );
    compose("stop", controller);
    await until("controller goes offline", async () => (await plugin("arr")).connection === "offline");
    assert.match((await toggle("arr", true, 409)).error, /compatible plugin/);
    console.log(
      "Plugin images: clean startup, wrong mount rejection, independent opt-in, settings, restart, disable, and offline rejection passed.",
    );
  } catch (error) {
    console.error(compose("--profile", "arr-automation", "--profile", "media-preparation", "logs", "--tail", "10"));
    throw error;
  } finally {
    compose("--profile", "arr-automation", "--profile", "media-preparation", "down", "--volumes");
    for (const asset of created) await rmdir(asset);
    await rmdir(workspace);
  }
}

await run();
