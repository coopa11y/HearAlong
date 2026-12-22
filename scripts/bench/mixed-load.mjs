import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { embyLoadDouble } from "../../test/fixtures/emby/emby-load-double.mjs";
import { exercise, pinnedAudio } from "./mixed-playback.mjs";

const rows = Number(process.env.HEARALONG_LOAD_ROWS ?? 20_000);
const clients = Number(process.env.HEARALONG_LOAD_CLIENTS ?? 6);
const seconds = Number(process.env.HEARALONG_LOAD_SECONDS ?? 30);
const changeCatalog = process.env.HEARALONG_LOAD_CHANGES === "1";
const base = "http://127.0.0.1:3000";
const changes = [
  "/api/library?limit=48",
  "/api/library?mediaType=movie&companion=missing&limit=48",
  "/api/library?search=Fixture%20Series&offset=500&limit=48",
];
let cookie;

async function call(route, init = {}) {
  const response = await fetch(base + route, {
    ...init,
    signal: AbortSignal.timeout(15_000),
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...init.headers },
  });
  if (!response.ok) throw new Error(`${route}: HTTP ${response.status}`);
  return response;
}

async function waitFor(description, predicate, timeout = 120_000) {
  const end = performance.now() + timeout;
  for (;;) {
    if (await predicate()) return;
    if (performance.now() >= end) throw new Error(`Timed out: ${description}`);
    await delay(100);
  }
}

async function listenerCookies(embyUrl) {
  const listeners = [];
  const post = (route, body, headers = {}) =>
    call(route, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  await post("/api/setup/media-server", { provider: "emby", url: embyUrl, apiKey: "synthetic-only" });
  await post("/api/setup/access", { userId: "benchmark", allowAllDevices: true });
  await post("/api/setup/media", {
    mappings: [{ embyPath: "/bench/media", containerPath: "/bench/media", alignedAudioGroup: "Fixture" }],
  });
  await post("/api/setup/companion-audio", {
    source: "embedded",
    sources: { embedded: true, prepared: false, separate: false },
  });
  await post("/api/setup/finish", {});
  assert.equal((await (await call("/api/setup/status")).json()).mode, "ready");
  for (let i = 0; i < clients; ++i) {
    const username = "Fixture listener " + (i + 1);
    const password = randomBytes(24).toString("base64url");
    await post("/api/admin/accounts", { username, password, role: "listener", embyUserId: "benchmark" });
    const login = await post("/api/setup/login", { username, password }, { Cookie: "" });
    const listener = login.headers.get("set-cookie")?.split(";")[0];
    assert.ok(listener);
    listeners.push(listener);
  }
  return listeners;
}

async function main() {
  assert.ok(Number.isInteger(rows) && rows >= 500 && rows <= 100_000);
  assert.ok(Number.isInteger(clients) && clients >= 1 && clients <= 24);
  assert.ok(Number.isInteger(seconds) && seconds >= 10 && seconds <= 120);
  const emby = await embyLoadDouble(rows);
  const code = randomBytes(16).toString("hex").toUpperCase();
  const env = {
    ...process.env,
    HOST: "127.0.0.1",
    PORT: "3000",
    EMBY_URL: emby.url,
    HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS: emby.url,
    EMBY_TEST_DURATION_SECONDS: String(10 * seconds + 180),
    EMBY_TEST_USERNAME: "Fixture listener",
    EMBY_TEST_PASSWORD: randomBytes(24).toString("base64url"),
    EMBY_TEST_USER_ID: "benchmark",
    EMBY_TEST_SERVER_ID: "fixture-server",
    EMBY_TEST_DEVICE_ID: "benchmark-playback-device",
    HEARALONG_CONFIG_DIR: "/bench/config",
    HEARALONG_SETUP_CODE: code,
    BROWSER_AUDIO_ROOT: "/bench/browser-audio",
    ALIGNED_AUDIO_ROOT: "/bench/output",
    HEARALONG_DECODER_SOCKET: "/bench/decoder.sock",
    HEARALONG_DECODER_INPUT_ROOTS: "/bench/media:/bench/ad:/bench/output",
    HEARALONG_DECODER_STAGING: "/bench/decoder-work",
  };
  // The player needs EMBY_URL. Configure the app once through the setup API;
  // pre-seeding it with the same address would trigger server replacement protection.
  delete env.EMBY_API_KEY;
  delete env.EMBY_USER_ID;
  delete env.HEARALONG_MEDIA_PATH_MAPPINGS;
  delete env.HEARALONG_COMPANION_PATH_MAPPINGS;
  const children = [];
  function start(script, args, logName) {
    const output = createWriteStream(`/bench/${logName}`);
    const child = spawn(process.execPath, [script, ...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.pipe(output, { end: false });
    child.stderr.pipe(output, { end: false });
    child.on("close", () => output.end());
    children.push(child);
  }
  try {
    start("/app/server/dist/media-decoder.js", [], "decoder.log");
    start("/app/server/dist/index.js", [], "app.log");
    start(
      fileURLToPath(new URL("../../test/fixtures/emby/emby-playback-fixture.mjs", import.meta.url)),
      ["item-0"],
      "fixture.log",
    );
    await waitFor("HearAlong starts", async () => (await call("/api/health").catch(() => null)) !== null);
    const unlocked = await call("/api/setup/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    });
    cookie = unlocked.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const claimed = await call("/api/setup/security", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerName: "Benchmark owner", password: randomBytes(24).toString("base64url") }),
    });
    assert.equal(claimed.status, 200);
    cookie = claimed.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const listeners = await listenerCookies(emby.url);
    // Setup and the initial library request already schedule catalog scanning.
    // Wait for that scan rather than racing it with a duplicate refresh.
    let lastReadySample;
    await waitFor(
      "catalog and companion session ready",
      async () => {
        const [page, session] = await Promise.all([
          call(changes[0]).then(r => r.json()),
          call("/api/session").then(r => r.json()),
        ]);
        const sample = JSON.stringify({
          scanning: page.scanning,
          titles: page.total,
          language: page.primaryLanguage,
          lastScanAt: page.lastScanAt,
          sessionState: session.state,
          companionAvailable: session.companionAudio?.available,
          companionReason: session.companionAudio?.reason,
        });
        if (sample !== lastReadySample) console.log("Benchmark readiness:", (lastReadySample = sample));
        if (!page.scanning && page.lastScanAt)
          assert.equal(page.total, rows, "The catalog did not index the expected fixture titles");
        return !page.scanning && page.total === rows && session.state === "ready";
      },
      rows <= 20_000 ? 45_000 : 120_000,
    );
    await waitFor("isolated worker staged", async () =>
      access("/bench/worker-ready").then(
        () => true,
        () => false,
      ),
    );
    const audio = pinnedAudio(await (await call("/api/session?sessionId=fixture-session")).json());
    const cold = performance.now();
    const first = await call(audio.url);
    assert.equal(first.headers.get("etag"), audio.etag);
    assert.ok((await first.arrayBuffer()).byteLength > 1000);
    const coldJoinMs = Math.round(performance.now() - cold);
    const workload = { emby, listeners, audio, call, waitFor, base, cookie, seconds, changes, changeCatalog, rows };
    const baseline = await exercise(workload, false);
    const mixed = await exercise(workload, true);
    const cgroupPeakBytes = Number(await readFile("/sys/fs/cgroup/memory.peak", "utf8").catch(() => ""));
    const report = { rows, clients, seconds, changeCatalog, coldJoinMs, baseline, mixed, cgroupPeakBytes };
    const json = JSON.stringify(report, null, 2);
    await writeFile("/bench/mixed-result.json", json);
    console.log(json);
  } finally {
    for (const child of children) child.kill("SIGTERM");
    emby.close();
  }
}

await main();
