import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

const embyUrl = required("EMBY_URL").replace(/\/$/, "");
const embyAddress = new URL(embyUrl);
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(embyAddress.hostname);
if ((embyAddress.protocol !== "https:" && !(loopback && embyAddress.protocol === "http:")) ||
    embyAddress.username || embyAddress.password || embyAddress.search || embyAddress.hash) {
  throw new Error("The test fixture requires HTTPS or isolated loopback HTTP, without URL credentials.");
}
let activeToken;
let activeUserId;
const itemIds = [
  process.argv[2] ?? process.env.EMBY_TEST_ITEM_ID,
  process.argv[3] ?? process.env.EMBY_TEST_NEXT_ITEM_ID,
].filter(Boolean);
const durationSeconds = Number(process.env.EMBY_TEST_DURATION_SECONDS ?? "300");
const nextItemAfterSeconds = Number(process.env.EMBY_TEST_NEXT_AFTER_SECONDS ?? "15");
const playSessionId = randomUUID().replaceAll("-", "");

if (itemIds.length === 0) throw new Error("Pass an Emby item ID or set EMBY_TEST_ITEM_ID.");

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

function authorization() {
  return [
    'MediaBrowser Client="HearAlong Test Client"',
    `Device="${deviceName}"`,
    `DeviceId="${deviceId}"`,
    'Version="0.1.3"',
    ...(activeToken ? [`Token="${activeToken}"`] : []),
  ].join(", ");
}

async function request(pathname, init = {}) {
  const response = await fetch(`${embyUrl}/emby${pathname}`, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
    headers: {
      Accept: "application/json",
      ...(activeToken ? { "X-Emby-Token": activeToken } : {}),
      "X-Emby-Authorization": authorization(),
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers,
    },
  });
  if (!response.ok) throw new Error(`Emby fixture request failed (HTTP ${response.status}).`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

const fixtureState = process.env.EMBY_TEST_STATE_FILE
  ? await readFile(process.env.EMBY_TEST_STATE_FILE, "utf8").catch(() => "")
  : "";
const fixtureSettings = new Map(fixtureState.split(/\r?\n/).flatMap((line) => {
  const separator = line.indexOf("=");
  return separator > 0 ? [[line.slice(0, separator), line.slice(separator + 1)]] : [];
}));
const testUserName = process.env.EMBY_TEST_USERNAME ?? fixtureSettings.get("EMBY_TEST_USERNAME");
const testPassword = process.env.EMBY_TEST_PASSWORD ?? fixtureSettings.get("EMBY_TEST_PASSWORD");
const testUserId = process.env.EMBY_TEST_USER_ID ?? fixtureSettings.get("EMBY_TEST_USER_ID");
const serverId = process.env.EMBY_TEST_SERVER_ID ?? fixtureSettings.get("EMBY_TEST_SERVER_ID");
const deviceId = process.env.EMBY_TEST_DEVICE_ID ?? fixtureSettings.get("EMBY_TEST_DEVICE_ID");
const deviceName = process.env.EMBY_TEST_DEVICE_NAME?.trim() || "HearAlong Test Client";
if (!testUserName || !testPassword || !testUserId || !serverId || !/^[\w-]{1,128}$/.test(deviceId ?? "") || /["\r\n]/.test(deviceName)) {
  throw new Error("Supply the dedicated Emby test identity, stable server and user IDs, and dedicated device ID.");
}
if ((await request("/System/Info/Public"))?.Id !== serverId) {
  throw new Error("Emby did not identify itself as the server bound to the playback fixture.");
}
const authentication = await request("/Users/AuthenticateByName", {
  method: "POST",
  body: JSON.stringify({ Username: testUserName, Pw: testPassword }),
});
if (authentication?.User?.Id !== testUserId || authentication.User.Policy?.IsAdministrator !== false ||
    typeof authentication.AccessToken !== "string" || !authentication.AccessToken) {
  throw new Error("Emby did not authenticate the designated non-administrator fixture user.");
}
activeToken = authentication.AccessToken;
activeUserId = authentication.User.Id;

async function loadItem(id) {
  return request(`/Users/${encodeURIComponent(activeUserId)}/Items/${encodeURIComponent(id)}?Fields=Path,MediaSources`);
}

let item = await loadItem(itemIds[0]);
let mediaSource = item.MediaSources?.[0];
let audioStreams = mediaSource?.MediaStreams?.filter((stream) => stream.Type === "Audio") ?? [];
let audioStreamIndex = mediaSource?.DefaultAudioStreamIndex ?? audioStreams[0]?.Index ?? null;
let positionTicks = 0;
let lastStartedAt = Date.now();
let paused = false;
let stopped = false;

function currentPositionTicks() {
  if (paused || stopped) return positionTicks;
  return positionTicks + (Date.now() - lastStartedAt) * 10_000;
}

function playbackInfo(eventName) {
  return {
    ItemId: item.Id,
    MediaSourceId: mediaSource?.Id ?? item.Id,
    PlaySessionId: playSessionId,
    QueueableMediaTypes: ["Video"],
    CanSeek: true,
    IsPaused: paused,
    IsMuted: false,
    PositionTicks: Math.round(currentPositionTicks()),
    VolumeLevel: 100,
    PlayMethod: "DirectPlay",
    AudioStreamIndex: audioStreamIndex,
    PlaybackRate: 1,
    ...(eventName ? { EventName: eventName } : {}),
  };
}

async function reportProgress(eventName = "TimeUpdate") {
  await request("/Sessions/Playing/Progress", {
    method: "POST",
    body: JSON.stringify(playbackInfo(eventName)),
  });
}

async function setPaused(nextPaused) {
  if (paused === nextPaused) return;
  positionTicks = currentPositionTicks();
  paused = nextPaused;
  lastStartedAt = Date.now();
  await reportProgress(nextPaused ? "Pause" : "Unpause");
}

async function handleRemoteMessage(event) {
  const message = JSON.parse(String(event.data));
  const messageType = String(message.MessageType ?? "").toLowerCase();
  const data = typeof message.Data === "string" ? JSON.parse(message.Data) : (message.Data ?? {});
  const command = String(data.Command ?? data.Name ?? "").toLowerCase();
  if (messageType === "playstate" || messageType === "playstatecommand") {
    if (command === "pause") await setPaused(true);
    if (command === "unpause" || command === "play") await setPaused(false);
  }
  if (messageType === "generalcommand" && command === "setaudiostreamindex") {
    audioStreamIndex = Number(data.Arguments?.Index);
    await reportProgress("AudioTrackChange");
  }
}

const socketUrl = new URL(`${embyUrl.replace(/^http/, "ws")}/embywebsocket`);
socketUrl.searchParams.set("deviceId", deviceId);
const socket = new WebSocket(socketUrl, { headers: { "X-Emby-Token": activeToken } });
socket.addEventListener("message", (event) => void handleRemoteMessage(event));
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", () => reject(new Error("The Emby WebSocket connection failed.")), { once: true });
});

await request("/Sessions/Playing", {
  method: "POST",
  body: JSON.stringify(playbackInfo()),
});
const sessions = await request(`/Sessions?DeviceId=${encodeURIComponent(deviceId)}`);
let session = sessions.find((candidate) => candidate.DeviceId === deviceId);
if (!session) throw new Error("Emby did not create the controlled playback session.");
await request(`/Sessions/Capabilities/Full?Id=${encodeURIComponent(session.Id)}`, {
  method: "POST",
  body: JSON.stringify({
    PlayableMediaTypes: ["Video"],
    // Emby uses the PlayState capability name (capital S). The older
    // Playstate spelling leaves the session visible but not remotely
    // controllable, so pause/resume commands return 204 without reaching the
    // fixture's WebSocket.
    SupportedCommands: ["PlayState", "SetAudioStreamIndex"],
    SupportsMediaControl: true,
    SupportsSync: false,
  }),
});
session = (await request(`/Sessions?DeviceId=${encodeURIComponent(deviceId)}`))
  .find((candidate) => candidate.DeviceId === deviceId);
if (!session) throw new Error("Emby removed the playback session while capabilities were being registered.");
console.log(JSON.stringify({
  sessionId: session.Id,
  deviceName,
  itemId: item.Id,
  title: item.Name,
  paused,
  supportsRemoteControl: session.SupportsRemoteControl,
  supportedCommands: session.SupportedCommands,
}));

const progressTimer = setInterval(() => void reportProgress().catch(console.error), 10_000);
const stopTimer = setTimeout(() => void stop(), durationSeconds * 1_000);
const nextItemTimer = itemIds[1]
  ? setTimeout(() => void transitionTo(itemIds[1]).catch((error) => {
    console.error(error);
    void stop();
  }), nextItemAfterSeconds * 1_000)
  : null;

async function transitionTo(id) {
  positionTicks = currentPositionTicks();
  await request("/Sessions/Playing/Stopped", {
    method: "POST",
    body: JSON.stringify(playbackInfo()),
  });
  item = await loadItem(id);
  mediaSource = item.MediaSources?.[0];
  audioStreams = mediaSource?.MediaStreams?.filter((stream) => stream.Type === "Audio") ?? [];
  audioStreamIndex = mediaSource?.DefaultAudioStreamIndex ?? audioStreams[0]?.Index ?? null;
  positionTicks = 0;
  lastStartedAt = Date.now();
  paused = false;
  await request("/Sessions/Playing", {
    method: "POST",
    body: JSON.stringify(playbackInfo()),
  });
  const currentSession = (await request(`/Sessions?DeviceId=${encodeURIComponent(deviceId)}`))
    .find((candidate) => candidate.DeviceId === deviceId);
  console.log(JSON.stringify({
    transitionedTo: item.Id,
    title: item.Name,
    sessionId: currentSession?.Id ?? null,
    sameSession: currentSession?.Id === session.Id,
  }));
}

async function stop() {
  if (stopped) return;
  positionTicks = currentPositionTicks();
  stopped = true;
  clearInterval(progressTimer);
  clearTimeout(stopTimer);
  if (nextItemTimer) clearTimeout(nextItemTimer);
  await request("/Sessions/Playing/Stopped", {
    method: "POST",
    body: JSON.stringify(playbackInfo()),
  });
  socket.close();
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => void stop().finally(() => process.exit(0)));
}
