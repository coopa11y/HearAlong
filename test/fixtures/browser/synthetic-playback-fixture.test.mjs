import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createSyntheticPlayback } from "./synthetic-playback-fixture.mjs";

test("serves seekable synthetic audio and exposes repeatable mobile scenarios", async t => {
  const playback = createSyntheticPlayback({
    tracks: { english: [], ad: [] },
    extended: true,
    json(response, value, status = 200) {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(value));
    },
  });
  const server = createServer((req, res) => void playback(req, res, new URL(req.url, "http://localhost")));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const fetchFixture = (path, options) => fetch(`http://127.0.0.1:${server.address().port}${path}`, options);
  const scenario = action => fetchFixture(`/api/fixture/playback?action=${action}`, { method: "POST" });

  const wave = await fetchFixture("/api/audio/file.m4a", { headers: { Range: "bytes=0-43" } });
  assert.equal(wave.status, 206);
  assert.equal(wave.headers.get("content-range"), "bytes 0-43/33600044");
  const header = Buffer.from(await wave.arrayBuffer());
  assert.equal(header.toString("ascii", 0, 4), "RIFF");
  assert.equal((await fetchFixture("/api/audio/file.m4a", { headers: { Range: "bytes=33600044-" } })).status, 416);

  const first = await (await fetchFixture("/api/session")).json();
  assert.equal(first.nowPlaying.durationMs, 0, "File-only fixtures must not advertise a segmented timeline");
  const next = await (await scenario("next")).json();
  assert.notEqual(next.nowPlaying.id, first.nowPlaying.id);
  assert.equal(next.episode, 1);
  const pause = playbackTarget =>
    fetchFixture("/api/session/fixture-tv/control", {
      method: "POST",
      body: JSON.stringify({ command: "pause", playbackTarget }),
    });
  assert.equal((await pause(first.playbackTarget)).status, 409);
  assert.equal((await (await fetchFixture("/api/session")).json()).nowPlaying.paused, false);
  assert.equal((await pause(next.playbackTarget)).status, 200);
  assert.equal((await (await fetchFixture("/api/session")).json()).nowPlaying.paused, true);
  await (await scenario("disconnect")).json();
  await assert.rejects(fetchFixture("/api/session"));
  await (await scenario("reconnect")).json();
  assert.equal((await fetchFixture("/api/session")).status, 200);
  const reset = await (await scenario("reset")).json();
  assert.equal(reset.nowPlaying.id, first.nowPlaying.id);
  assert.equal(reset.nowPlaying.paused, false);
  assert.equal(reset.commandCount, 0);
});
