import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

export function pinnedAudio(session) {
  assert.equal(session.state, "ready");
  assert.equal(session.sessionId, "fixture-session");
  assert.equal(session.nowPlaying.id, "item-0");
  const { streams, streamIndex } = session.companionAudio;
  const selected = streams.find(stream => stream.index === streamIndex);
  assert.match(selected?.generation ?? "", /^[a-f0-9]{64}$/, "Missing audio generation on the selected fixture track");
  const query = new URLSearchParams({
    sessionId: session.sessionId,
    itemId: session.nowPlaying.id,
    streamIndex: String(streamIndex),
    generation: selected.generation,
  });
  const { playbackTarget } = session;
  assert.match(playbackTarget ?? "", /^[a-f0-9]{64}$/, "Missing playback target for the selected benchmark title");
  query.set("playbackTarget", playbackTarget);
  return { url: "/api/audio/file.m4a?" + query, etag: '"' + selected.generation + '"', playbackTarget };
}

export async function sendControl(call, audio, command) {
  // Never retarget a running measurement to a new title.
  await call("/api/session/fixture-session/control", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, playbackTarget: audio.playbackTarget }),
  });
}

function stats(values) {
  const numbers = values.toSorted((a, b) => a - b);
  const pick = p => Math.round(numbers[Math.ceil(numbers.length * p) - 1] ?? 0);
  return { count: numbers.length, p50ms: pick(0.5), p95ms: pick(0.95), maxMs: pick(1) };
}

function decodePlayback(audioUrl, cookie, seconds) {
  return new Promise((resolve, reject) => {
    const started = performance.now();
    let lastProgress = started;
    let maxGap = 0;
    let durationMicros = 0;
    let partial = "";
    const child = spawn(
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-headers",
        `Cookie: ${cookie}\r\n`,
        "-readrate",
        "1",
        "-i",
        audioUrl,
        "-t",
        String(seconds),
        "-map",
        "0:a:0",
        "-stats_period",
        "0.5",
        "-progress",
        "pipe:1",
        "-f",
        "null",
        "-",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    child.stdout.setEncoding("utf8").on("data", chunk => {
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
    child.on("close", code => {
      clearTimeout(timer);
      if (code !== 0 || durationMicros < (seconds - 1) * 1e6) {
        reject(new Error(`Playback did not continuously decode: exit ${code}, duration ${durationMicros / 1e6}s`));
      } else {
        resolve({
          decodedSeconds: durationMicros / 1e6,
          maxProgressGapMs: Math.round(maxGap),
          wallMs: Math.round(performance.now() - started),
        });
      }
    });
  });
}

export async function exercise(
  { emby, listeners, audio, call, waitFor, base, cookie, seconds, changes, changeCatalog, rows },
  mixed,
) {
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
      if (page.scanning) {
        scanning++;
        measurements.browseDuringRefresh.push(elapsed);
      }
      const track = await timed("session", async () => {
        const session = await (await get("/api/session?sessionId=fixture-session")).json();
        const track = pinnedAudio(session);
        assert.equal(track.playbackTarget, audio.playbackTarget, "Title changed during benchmark");
        return track;
      });
      await timed("audioRange", async () => {
        const response = await get(track.url, { Range: "bytes=0-65535" });
        assert.equal(response.headers.get("etag"), track.etag);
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
        await sendControl(call, audio, "pause");
        await waitFor(
          "pause reaches fixture and is observed",
          async () => (await (await call("/api/session")).json()).nowPlaying?.paused,
          5000,
        );
      });
      await timed("seek", async () => {
        const target = 5000 + step * 8000;
        emby.seek(target);
        await waitFor(
          "seeked playback position is reported",
          async () => (await (await call("/api/session")).json()).nowPlaying?.positionMs === target,
          5000,
        );
        const response = await call(audio.url, { headers: { Range: "bytes=32768-40959", "If-Range": audio.etag } });
        assert.equal(response.headers.get("etag"), audio.etag);
        assert.equal(response.status, 206);
        assert.equal((await response.arrayBuffer()).byteLength, 8192);
      });
      await sendControl(call, audio, "unpause");
    }
  };
  const [playback] = await Promise.all([
    decodePlayback(base + audio.url, cookie, seconds),
    ...workers.map(worker => worker()),
    controls(),
  ]);
  const refreshMs = await refresh;
  if (mixed) assert.ok(scanning > 0, "No traffic overlapped catalog refresh");
  if (mixed && changeCatalog) {
    const page = await (await call("/api/library?search=Catalog%20change%20marker&limit=1")).json();
    assert.equal(page.total, 128);
    assert.ok(page.items[0]?.id.startsWith("emby:replacement-"));
    assert.equal((await (await call(changes[0])).json()).total, rows);
  }
  return {
    scanningSamples: scanning,
    refreshMs,
    playback,
    ...Object.fromEntries(Object.entries(measurements).map(([key, values]) => [key, stats(values)])),
  };
}
