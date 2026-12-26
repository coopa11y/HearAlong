// Test-only, synthetic playback. No access to Emby, local media or account data.
const rate = 8_000;

function syntheticAudio(durationMs, audible) {
  const samples = (durationMs / 1_000) * rate;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  if (audible) {
    const tone = Buffer.alloc(rate * 2);
    for (let i = 0; i < rate; i++) tone.writeInt16LE(Math.round(300 * Math.sin((i / rate) * 440 * 2 * Math.PI)), i * 2);
    for (let i = 44; i < wav.length; i += tone.length) tone.copy(wav, i);
  }
  return wav;
}

function sendAudio(request, response, audio) {
  const headers = { "Content-Type": "audio/wav", "Accept-Ranges": "bytes" };
  const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "");
  if (!range) {
    response.writeHead(200, { ...headers, "Content-Length": audio.length });
    return response.end(request.method === "HEAD" ? undefined : audio);
  }
  const start = Number(range[1]);
  const end = range[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1;
  if (start > end) return response.writeHead(416, { "Content-Range": `bytes */${audio.length}` }).end();
  response.writeHead(206, {
    ...headers,
    "Content-Length": end - start + 1,
    "Content-Range": `bytes ${start}-${end}/${audio.length}`,
  });
  return response.end(request.method === "HEAD" ? undefined : audio.subarray(start, end + 1));
}

async function readPayload(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 1024) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    return null;
  }
}

export function createSyntheticPlayback({ json, tracks, extended, failStream, televisionTrackControl = !failStream }) {
  const durationMs = extended ? 2_100_000 : 180_000;
  let paused = false;
  let positionMs = 0;
  let startedAt = Date.now();
  let episode = 0;
  let commandCount = 0;
  let televisionIndex = tracks.english[0]?.index ?? null;
  const selectable = [...tracks.english, ...(tracks.spanish ?? [])];
  let televisionTracks = selectable;
  let disconnected = false;
  let audio;
  let audioRequests = 0;
  const position = () => Math.min(durationMs - 1_000, positionMs + (paused ? 0 : Date.now() - startedAt));
  const state = () => {
    const title = episode ? "Second Signal" : "Prairie Signal";
    return {
      state: "ready",
      sessionId: "fixture-tv",
      deviceName: "Fixture TV",
      playbackTarget: episode.toString(16).padStart(64, "0"),
      supportsRemoteAudioSelection: televisionTrackControl,
      availableSessions: [{ id: "fixture-tv", title, deviceName: "Fixture TV", paused }],
      // This fixture serves one seekable file. Only provider tests exercise the HLS routes.
      nowPlaying: { id: `fixture-item-${episode}`, title, positionMs: position(), durationMs: 0, paused },
      televisionAudio: { selectedIndex: televisionIndex, streams: televisionTracks },
      companionAudio: {
        available: true,
        reason: null,
        streamIndex: 2,
        streamTitle: "English Audio Description",
        streams: tracks.ad,
      },
      checkedAt: new Date().toISOString(),
    };
  };

  function scenario(request, response, url) {
    if (request.method === "POST") {
      const action = url.searchParams.get("action");
      switch (action) {
        case "mixed-tracks":
          televisionTracks = [...selectable, { ...tracks.ad[0], remoteSelectable: false }];
          break;
        case "seek": {
          const delta = Number(url.searchParams.get("seconds"));
          if (!Number.isFinite(delta) || Math.abs(delta) > 60) {
            return json(response, { error: "Invalid fixture seek" }, 400);
          }
          positionMs = Math.max(0, Math.min(durationMs - 1000, position() + delta * 1000));
          startedAt = Date.now();
          break;
        }
        case "disconnect":
          disconnected = true;
          break;
        case "reconnect":
          disconnected = false;
          break;
        case "reset":
          televisionTracks = selectable;
          episode = 0;
          commandCount = 0;
          televisionIndex = tracks.english[0]?.index ?? null;
          // Reset playback the same way as advancing to a new episode.
          disconnected = false;
          positionMs = 0;
          startedAt = Date.now();
          paused = false;
          audioRequests = 0;
          break;
        case "next":
          episode++;
          disconnected = false;
          positionMs = 0;
          startedAt = Date.now();
          paused = false;
          break;
        default:
          break;
      }
    }
    return json(response, { episode, commandCount, audioRequests, ...state() });
  }

  return async (request, response, url) => {
    switch (url.pathname) {
      case "/api/session":
        if (disconnected) response.destroy();
        else json(response, state());
        break;
      case "/api/audio/file.m4a":
        if (failStream && url.searchParams.get("streamIndex") === String(failStream)) {
          json(response, { error: "Synthetic track failure" }, 404);
          break;
        }
        audioRequests++;
        audio ??= syntheticAudio(durationMs, extended);
        sendAudio(request, response, audio);
        break;
      case "/api/session/fixture-tv/control": {
        const control = request.method === "POST" ? await readPayload(request) : null;
        const command = control?.command;
        if (command !== "pause" && command !== "unpause") {
          json(response, { error: "Unsupported fixture command" }, 400);
          break;
        }
        if (control.playbackTarget !== state().playbackTarget) {
          json(response, { error: "Playback changed." }, 409);
          break;
        }
        positionMs = position();
        paused = command === "pause";
        startedAt = Date.now();
        commandCount++;
        json(response, { status: "ok" });
        break;
      }
      case "/api/session/fixture-tv/prepare": {
        const selection = request.method === "POST" ? await readPayload(request) : null;
        if (selection?.playbackTarget !== state().playbackTarget) {
          json(response, { error: "Playback changed." }, 409);
          break;
        }
        const index = selection.streamIndex;
        const track = televisionTrackControl && televisionTracks.find(item => item.index === index);
        if (!track || track.remoteSelectable === false) {
          json(response, { error: "Select an available fixture track explicitly" }, 400);
          break;
        }
        const changed = televisionIndex !== index;
        televisionIndex = index;
        if (changed) commandCount++;
        json(response, { streamIndex: index, streamTitle: track.label, changed });
        break;
      }
      case "/api/fixture/playback":
        if (!extended) return false;
        scenario(request, response, url);
        break;
      default:
        return false;
    }
    return true;
  };
}
