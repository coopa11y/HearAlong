import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { embyLoadDouble } from "../../test/fixtures/emby/emby-load-double.mjs";

const rows = Number(process.env.HEARALONG_LOAD_ROWS ?? 20_000);
const clients = Number(process.env.HEARALONG_LOAD_CLIENTS ?? 6);
const seconds = Number(process.env.HEARALONG_LOAD_SECONDS ?? 30);
const changeCatalog = process.env.HEARALONG_LOAD_CHANGES === "1";
const base = "http://127.0.0.1:3000";
const changes = ["/api/library?limit=48", "/api/library?mediaType=movie&companion=missing&limit=48",
  "/api/library?search=Fixture%20Series&offset=500&limit=48"];
const audioUrl = "/api/audio/file.m4a?sessionId=fixture-session&itemId=item-0";
let cookie;

async function call(route, init = {}) {
  const response = await fetch(base + route, {
    ...init, signal: AbortSignal.timeout(15_000),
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

function stats(values) {
  const numbers = values.toSorted((a, b) => a - b);
  const pick = (p) => Math.round(numbers[Math.ceil(numbers.length * p) - 1] ?? 0);
  return { count: numbers.length, p50ms: pick(0.5), p95ms: pick(.95), maxMs: pick(1) };
}

function decodePlayback() {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let lastProgress = started;
    let maxGap = 0;
    let durationMicros = 0;
    let partial = "";
    const child = spawn("ffmpeg", ["-v", "error", "-nostdin", "-headers", `Cookie: ${cookie}\r\n`,
      "-readrate", "1", "-i", base + audioUrl, "-t", String(seconds), "-map", "0:a:0",
      "-stats_period", "0.5", "-progress", "pipe:1", "-f", "null", "-"], { stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.setEncoding("utf8").on("data", (chunk) => {
      const lines = (partial + chunk).split("\n");
      partial = lines.pop();
      for (const line of lines) {
        const current = Number(/^out_time_us=(\d+)$/.exec(line)?.[1]);
        if (!(current > durationMicros)) continue;
        durationMicros = current;
        const now = performance.now();
        maxGap = Math.max(maxGap, now - lastProgress);
        lastProgress = now;
      }
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), (seconds + 20) * 1000);
    child.on("error", reject);
    child.stderr.resume();
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || durationMicros < (seconds - 1) * 1e6) {
        reject(new Error(`Playback did not continuously decode: exit ${code}, duration ${durationMicros / 1e6}s`));
      } else {
        resolve({ decodedSeconds: durationMicros / 1e6, maxProgressGapMs: Math.round(maxGap),
          wallMs: Math.round(performance.now() - started) });
      }
    });
  });
}

async function exercise(emby, listeners, mixed) {
  const measurements = { browse: [], browseDuringRefresh: [], audioRange: [], session: [], pause: [], seek: [] };
  let scanning = 0;
  let refresh;
  const start = performance.now();
  const until = start + seconds * 1000;
  if (mixed) {
    await writeFile("/bench/mixed-started", "");
    if (changeCatalog) emby.changeCatalog();
    await call("/api/library/refresh", { method: "POST" });
    refresh = (async () => {
      await waitFor("catalog refresh", async () => !(await (await call(changes[0])).json()).scanning);
      return Math.round(performance.now() - start);
    })();
  }
  async function timed(field, fn) {
    const start = performance.now();
    const value = await fn();
    measurements[field].push(performance.now() - start);
    return value;
  }
  const workers = listeners.map((listener, index) => async () => {
    const get = (route, headers) => call(route, { headers: { Cookie: listener, ...headers } });
    let sample = 0;
    while (performance.now() < until) {
      const began = performance.now();
      const page = await (await get(changes[(index + sample) % changes.length])).json();
      const elapsed = performance.now() - began;
      measurements.browse.push(elapsed);
      assert.ok(page.items.length <= 48);
      if (page.scanning) { scanning++; measurements.browseDuringRefresh.push(elapsed); }
      await timed("session", async () => {
        const session = await (await get("/api/session?sessionId=fixture-session")).json();
        assert.equal(session.state, "ready");
      });
      await timed("audioRange", async () => {
        const response = await get(audioUrl, { Range: "bytes=0-65535" });
        assert.equal(response.status, 206);
        assert.ok((await response.arrayBuffer()).byteLength > 1000);
      });
      sample++;
      await delay(600);
    }
  });
  const controls = async () => {
    for (let step = 0; step < 4; step++) {
      await delay(seconds * 100);
      await timed("pause", async () => {
        await call("/api/session/fixture-session/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"command":"pause"}' });
        await waitFor("pause reaches fixture and is observed", async () => (await (await call("/api/session")).json()).nowPlaying?.paused, 5000);
      });
      await timed("seek", async () => {
        const target = 5000 + step * 8000;
        emby.seek(target);
        await waitFor("seeked playback position is reported", async () => (await (await call("/api/session")).json()).nowPlaying?.positionMs === target, 5000);
        const response = await call(audioUrl, { headers: { Range: "bytes=32768-40959" } });
        assert.equal(response.status, 206);
        assert.equal((await response.arrayBuffer()).byteLength, 8192);
      });
      await call("/api/session/fixture-session/control", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"command":"unpause"}' });
    }
  };
  const [playback] = await Promise.all([decodePlayback(), ...workers.map((worker) => worker()), controls()]);
  const refreshMs = await refresh;
  if (mixed) assert.ok(scanning > 0, "No traffic overlapped catalog refresh");
  if (mixed && changeCatalog) {
    const page = await (await call("/api/library?search=Catalog%20change%20marker&limit=1")).json();
    assert.equal(page.total, 128);
    assert.ok(page.items[0]?.id.startsWith("emby:replacement-"));
    assert.equal((await (await call(changes[0])).json()).total, rows);
  }
  return { scanningSamples: scanning, refreshMs, playback, ...Object.fromEntries(Object.entries(measurements).map(([key, values]) => [key, stats(values)])) };
}

async function listenerCookies(embyUrl) {
  const listeners = [];
  const post = (route, body, headers = {}) => call(route, {
    method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body),
  });
  await post("/api/setup/media-server", { provider: "emby", url: embyUrl, apiKey: "synthetic-only" });
  await post("/api/setup/access", { userId: "benchmark", allowAllDevices: true });
  await post("/api/setup/media", { mappings: [{ embyPath: "/bench/media", containerPath: "/bench/media", alignedAudioGroup: "Fixture" }] });
  await post("/api/setup/companion-audio", { source: "embedded", sources: { embedded: true, prepared: false, separate: false },
    processingDevice: "cpu", minimumConfidence: 0.9 });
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
  const env = { ...process.env, HOST: "127.0.0.1", PORT: "3000", EMBY_URL: emby.url, EMBY_API_KEY: "synthetic-only",
    HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS: emby.url,
    EMBY_USER_ID: "benchmark", EMBY_TEST_DURATION_SECONDS: String(10 * seconds + 180),
    EMBY_TEST_USERNAME: "Fixture listener", EMBY_TEST_PASSWORD: randomBytes(24).toString("base64url"), EMBY_TEST_USER_ID: "benchmark",
    EMBY_TEST_SERVER_ID: "fixture-server", EMBY_TEST_DEVICE_ID: "benchmark-playback-device",
    HEARALONG_CONFIG_DIR: "/bench/config", HEARALONG_SETUP_CODE: code, BROWSER_AUDIO_ROOT: "/bench/browser-audio",
    ALIGNED_AUDIO_ROOT: "/bench/output", HEARALONG_DECODER_SOCKET: "/bench/decoder.sock",
    HEARALONG_DECODER_INPUT_ROOTS: "/bench/media:/bench/ad:/bench/output",
    HEARALONG_DECODER_STAGING: "/bench/decoder-work",
    HEARALONG_COMPANION_PATH_MAPPINGS: '[{"normalPath":"/bench/media","companionPath":"/bench/ad"}]',
    HEARALONG_MEDIA_PATH_MAPPINGS: '[{"embyPath":"/bench/media","containerPath":"/bench/media","alignedAudioGroup":"Fixture"}]' };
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
    start(fileURLToPath(new URL("../../test/fixtures/emby/emby-playback-fixture.mjs", import.meta.url)), ["item-0"], "fixture.log");
    await waitFor("HearAlong starts", async () => (await call("/api/health").catch(() => null)) !== null);
    const unlocked = await call("/api/setup/unlock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code }) });
    cookie = unlocked.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const claimed = await call("/api/setup/security", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ownerName: "Benchmark owner", password: randomBytes(24).toString("base64url") }) });
    assert.equal(claimed.status, 200);
    cookie = claimed.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const listeners = await listenerCookies(emby.url);
    // Setup and the initial library request already schedule catalog scanning.
    // Wait for that scan rather than racing it with a duplicate refresh.
    let lastReadySample;
    await waitFor("catalog and companion session ready", async () => {
      const [page, session] = await Promise.all([call(changes[0]).then((r) => r.json()), call("/api/session").then((r) => r.json())]);
      const sample = JSON.stringify({ scanning: page.scanning, titles: page.total, language: page.primaryLanguage,
        lastScanAt: page.lastScanAt, sessionState: session.state, companionAvailable: session.companionAudio?.available,
        companionReason: session.companionAudio?.reason });
      if (sample !== lastReadySample) console.log("Benchmark readiness:", lastReadySample = sample);
      if (!page.scanning && page.lastScanAt) assert.equal(page.total, rows, "The catalog did not index the expected fixture titles");
      return !page.scanning && page.total === rows && session.state === "ready";
    }, rows <= 20_000 ? 45_000 : 120_000);
    await waitFor("isolated worker staged", async () => access("/bench/worker-ready").then(() => true, () => false));
    const cold = performance.now();
    assert.ok((await (await call(audioUrl)).arrayBuffer()).byteLength > 1000);
    const coldJoinMs = Math.round(performance.now() - cold);
    const baseline = await exercise(emby, listeners, false);
    const mixed = await exercise(emby, listeners, true);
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
