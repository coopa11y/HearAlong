import assert from "node:assert/strict";
import test from "node:test";
import { pinnedAudio, sendControl } from "../scripts/bench/mixed-playback.mjs";

test("benchmark controls stay with the first measured edition and cannot switch to another", async () => {
  const playbackTarget = "a".repeat(64);
  const session = {
    state: "ready",
    sessionId: "fixture-session",
    nowPlaying: { id: "item-0" },
    companionAudio: { streamIndex: 2, streams: [{ index: 2, generation: "b".repeat(64) }] },
  };
  assert.throws(() => pinnedAudio(session), /Missing playback target/);
  const track = pinnedAudio({ ...session, playbackTarget });
  assert.equal(new URL(track.url, "http://localhost").searchParams.get("playbackTarget"), playbackTarget);
  let current = playbackTarget;
  const sent = [];
  async function call(route, options) {
    assert.equal(route, "/api/session/fixture-session/control");
    assert.equal(options.method, "POST");
    const body = JSON.parse(options.body);
    if (body.playbackTarget !== current) throw new Error("HTTP 409");
    sent.push(body.command);
  }
  await sendControl(call, track, "pause");
  await sendControl(call, track, "unpause");
  current = "c".repeat(64);
  await assert.rejects(sendControl(call, track, "pause"), /HTTP 409/);
  assert.deepEqual(sent, ["pause", "unpause"]);
});
