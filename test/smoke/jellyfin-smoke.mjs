// Integration test against disposable Jellyfin and HearAlong containers only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { decodeProviderJson } from "/app/server/dist/emby-connection.js";

const jellyfin = "http://jellyfin-fixture:8096";
const app = "http://hearalong-smoke-app:3000";
const root = "/evidence";
const ownerName = "Fixture owner";
const client =
  'MediaBrowser Client="HearAlong smoke test", Device="Synthetic Player", DeviceId="smoke-fixture-player", Version="1"';
const password = () => randomBytes(24).toString("base64url");
let cookie;
const jellyfinJson = async response => decodeProviderJson("jellyfin", await response.text());

async function request(base, pathname, { method = "GET", body, token, headers, expected = [200, 204] } = {}) {
  const response = await fetch(base + pathname, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    headers: {
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...(base === jellyfin ? { Authorization: token ? client + ', Token="' + token + '"' : client } : {}),
      ...(base === app && cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!expected.includes(response.status))
    throw new Error(method + " " + pathname.split("?")[0] + ": HTTP " + response.status);
  const setCookie = response.headers.get("set-cookie");
  if (base === app && setCookie) cookie = setCookie.split(";")[0];
  return response;
}

async function poll(label, probe) {
  const until = performance.now() + 150_000;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (performance.now() >= until) throw new Error("Timed out: " + label);
    await wait(750);
  }
}

async function bootstrapJellyfin() {
  const pass = password(),
    user = "Fixture player";
  const publicInfo = await poll("Jellyfin HTTP", () =>
    request(jellyfin, "/System/Info/Public")
      .then(jellyfinJson)
      .catch(() => null),
  );
  assert.equal(publicInfo.StartupWizardCompleted, false, "Use a fresh disposable Jellyfin volume");
  await poll("Jellyfin first-run setup", () =>
    request(jellyfin, "/Startup/User")
      .then(async response => {
        await response.body?.cancel();
        return true;
      })
      .catch(() => null),
  );
  await request(jellyfin, "/Startup/User", { method: "POST", body: { Name: user, Password: pass } });
  await request(jellyfin, "/Startup/Complete", { method: "POST" });
  const actor = await jellyfinJson(
    await request(jellyfin, "/Users/AuthenticateByName", { method: "POST", body: { Username: user, Pw: pass } }),
  );
  const token = actor.AccessToken;
  assert.ok(token && actor.User.Id);
  const keys = await request(jellyfin, "/Auth/Keys?app=HearAlong%20smoke%20fixture", {
    method: "POST",
    token,
    expected: [200, 201, 204],
  });
  let key = keys.status === 204 ? null : (await jellyfinJson(keys)).AccessToken;
  if (!key) {
    const list = await jellyfinJson(await request(jellyfin, "/Auth/Keys", { token }));
    key = list.Items.find(item => item.AppName === "HearAlong smoke fixture")?.AccessToken;
  }
  assert.ok(key, "Jellyfin issued a fixture key");
  await request(
    jellyfin,
    "/Library/VirtualFolders?name=Fixture&collectionType=movies&paths=%2Ffixture-media&refreshLibrary=false",
    {
      method: "POST",
      body: { LibraryOptions: { EnableRealtimeMonitor: false, EnableInternetProviders: false } },
      token,
    },
  );
  // The first-run background scan can start before this folder exists. Request
  // another scan after the folder has been saved, then wait for the actual item.
  await request(jellyfin, "/Library/Refresh", { method: "POST", token });
  const item = await poll("Jellyfin fixture indexed", async () => {
    const items = await jellyfinJson(
      await request(
        jellyfin,
        "/Items?recursive=true&includeItemTypes=Movie&fields=Path,MediaSources&userId=" + actor.User.Id,
        { token },
      ),
    );
    return items.Items.find(entry => entry.Path?.endsWith("/Fixture Movie.mkv") || entry.Name === "Fixture Movie");
  });
  const playback = await jellyfinJson(
    await request(jellyfin, "/Items/" + item.Id + "/PlaybackInfo?userId=" + actor.User.Id, { token }),
  );
  const sourceId = playback.MediaSources?.[0]?.Id ?? item.MediaSources?.[0]?.Id ?? item.Id;
  return { key, token, userId: actor.User.Id, itemId: item.Id, sourceId };
}

async function configure(ownerPass, fixture) {
  const code = (await readFile(process.env.HEARALONG_FIXTURE_CLAIM_FILE ?? "/setup-code", "utf8")).trim();
  const post = (route, body) => request(app, "/api/setup/" + route, { method: "POST", body });
  await post("unlock", { code });
  await post("security", { ownerName, password: ownerPass });
  const connection = { provider: "jellyfin", url: jellyfin, apiKey: fixture.key };
  await post("media-server/test", connection);
  await post("media-server", connection);
  await post("access", { userId: fixture.userId, allowAllDevices: true });
  await post("media", {
    mappings: [{ embyPath: "/fixture-media", containerPath: "/media", alignedAudioGroup: "Media" }],
  });
  await post("companion-audio", {
    source: "embedded",
    sources: { embedded: true, prepared: false, separate: false },
    processingDevice: "cpu",
    minimumConfidence: 0.9,
  });
  await post("finish", {});
}

async function verify(ownerPass, fixture) {
  const denied = await request(app, "/api/library", { expected: [200, 401] });
  assert.equal(denied.status, 401);
  await request(app, "/api/setup/login", { method: "POST", body: { username: ownerName, password: ownerPass } });
  const ready = await (await request(app, "/api/setup/status")).json();
  assert.equal(ready.mode, "ready");
  assert.equal(ready.draft.emby.provider, "jellyfin");
  assert.equal(ready.draft.arrIntegration.enabled, false);
  await request(jellyfin, "/Sessions/Playing", {
    method: "POST",
    token: fixture.token,
    body: {
      ItemId: fixture.itemId,
      MediaSourceId: fixture.sourceId,
      PlaySessionId: "smoke-generated-playback",
      PositionTicks: 0,
      AudioStreamIndex: 1,
      CanSeek: true,
      PlayMethod: "DirectPlay",
    },
  });
  const session = await poll("Jellyfin playback seen in HearAlong", async () => {
    const current = await (await request(app, "/api/session")).json();
    return current.state === "ready" ? current : null;
  });
  const page = await poll("profile-scoped catalog", async () => {
    const value = await (await request(app, "/api/library?limit=10")).json();
    return value.total === 1 ? value : null;
  });
  assert.equal(page.total, 1);
  assert.ok(
    session.companionAudio.streams.some(track => track.audioDescription),
    "The playing edition exposes its described track.",
  );
  const id = session.sessionId ?? session.session?.id ?? session.playback?.sessionId;
  assert.ok(id, "HearAlong exposes the active session");
  const item = session.nowPlaying?.id;
  assert.equal(item, "jellyfin:" + fixture.itemId);
  const audio = "/api/audio/file.m4a?" + new URLSearchParams({ sessionId: id, itemId: item });
  const range = await request(app, audio, {
    headers: { Range: "bytes=0-4095" },
    expected: [206],
  });
  const bytes = Buffer.from(await range.arrayBuffer());
  assert.equal(bytes.length, 4096);
  assert.equal(bytes.subarray(4, 8).toString(), "ftyp");
  const etag = range.headers.get("etag");
  assert.match(etag ?? "", /^"[a-f0-9]{64}"$/);
  const missing = await request(app, audio, { headers: { Range: "bytes=4096-8191" }, expected: [409] });
  assert.match(await missing.text(), /rejoin/i);
  const seek = await request(app, audio, {
    headers: { Range: "bytes=4096-8191", "If-Range": etag },
    expected: [206],
  });
  assert.equal(seek.headers.get("etag"), etag);
  assert.match(seek.headers.get("content-range") ?? "", /^bytes 4096-8191\/\d+$/);
  assert.equal((await seek.arrayBuffer()).byteLength, 4096);
  const search = await request(app, "/api/library?search=generated-smoke-query");
  await search.body?.cancel();
  console.log(
    JSON.stringify({
      provider: "Jellyfin",
      phase: process.argv[2],
      setup: ready.mode,
      catalog: page.total,
      describedTrack: true,
      rangeBytes: bytes.length,
      seekVerified: true,
    }),
  );
}

await poll("HearAlong HTTP", () =>
  request(app, "/api/setup/status")
    .then(() => true)
    .catch(() => false),
);
const phase = process.argv[2];
if (phase === "fresh") {
  const fixture = await bootstrapJellyfin();
  const ownerPass = password();
  await configure(ownerPass, fixture);
  cookie = undefined;
  await writeFile(root + "/fixture-private.json", JSON.stringify({ ownerPass, fixture }), { mode: 0o600, flag: "wx" });
  await verify(ownerPass, fixture);
} else if (phase === "resume") {
  const { ownerPass, fixture } = JSON.parse(await readFile(root + "/fixture-private.json", "utf8"));
  await verify(ownerPass, fixture);
} else {
  throw new Error("Specify fresh or resume.");
}
