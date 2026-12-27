import type { FastifyInstance } from "fastify";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";

const provider = "https://playback.fixture";
// Generated with FFmpeg from a 440 Hz sine wave; AAC-LC in MPEG-TS.
const tone = Buffer.from(
  "R0AREABC8CUAAcEAAP8B/wAB/IAUSBIBBkZGbXBlZwlTZXJ2aWNlMDF3fEPK//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////9HQAAQAACwDQABwQAAAAHwACqxBLL//////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////0dQABAAArASAAHBAADhAPAAD+EA8AC2m8DZ////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////R0EAMAdQAAB7DH4AAAABwAIcgIAFIQAH2GH/8VBAFB/83gIATGF2YzYyLjI4LjEwNAACYKVUkNpyMvPHp541XnLlquskR5SSL8wkG3cD8F6r2LvuGy2paR/j0vN73q/J4G1MVWNs1prz6yUmmqpiuYqjJpSyUslppSaMlClGSjJRJrQ2htDAxs2DAyJEDGzZs2iRIpTZs3FFFFFFFFFFFFFFFEiKKKKKKJERERIRFFERRRIiiiKKKKLg//FHAQARUEAVP/wBOJTayV2UU6sp1ZLpz/Ptxps8av/61+/XGuNXr/+14/nzxrjV6//i9/588a61qw3+tjR9FBgLoEywhZ+p1m8pjbnAZzgMDO4TMDAzuEhIMDO4SEgwMDO7hISsGBgZ3cJCTkJsJd/hCrDdT5y5XpSt6UJvZm5QkqSzBpQkJJXgaUJCSV5wY2bCQkqDZuDAxsJCSrHLxDUUUUGooooo3G10UcD/8VBAEH/8AUKVtgphdkcTskcBABJXYfr1xrhev/T5/frjXGta/+v2/nzxbcu9CTuEPdS99SlsqOAznAZwkGJO4SEgwM7hITgHqXBEgCMWR/xURlQ2lukUDVN55v5zP56tY/n/PWA+XyeYAPl8vk88wAfL5fKBLyta6My8MMKFUc1HyoN8lcD/8VBACR/8ATiVtstSgdh241YASeO3Bo9iWuCfHvtEQ8vUDAHVljiATxjiAAAKq44zMB9vs3nA+w9/cASfP5+8IAHzA+PjRwEAM7UA////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////////44A=",
  "base64",
);
const decode = vi.fn(async () => tone);
const fullFile = vi.fn();
const probe = vi.fn();
let generation = 1n;

vi.mock("node:fs/promises", async loadOriginal => {
  const fs = await loadOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    realpath: (filename: string) =>
      filename === "/fixture/tone.ac3" ? Promise.resolve(filename) : fs.realpath(filename),
    stat: (filename: string, options: { bigint?: boolean }) =>
      filename === "/fixture/tone.ac3"
        ? Promise.resolve({
            dev: 1n,
            ino: generation,
            size: 123n,
            mtimeNs: generation,
            ctimeNs: generation,
            isFile: () => true,
          })
        : fs.stat(filename, options),
  };
});

vi.mock("./browser-audio-segments.js", async loadOriginal => ({
  ...(await loadOriginal<typeof import("./browser-audio-segments.js")>()),
  browserAudioSegment: () => decode(),
}));
vi.mock("./browser-audio.js", async loadOriginal => ({
  ...(await loadOriginal<typeof import("./browser-audio.js")>()),
  ensureBrowserAudio: () => fullFile(),
}));
vi.mock("./media-transport.js", async loadOriginal => ({
  ...(await loadOriginal<typeof import("./media-transport.js")>()),
  mediaProcess: (operation: { type: string; input: string }) => {
    expect(operation).toEqual({ type: "probe", input: "/fixture/tone.ac3" });
    probe();
    const output = new PassThrough();
    output.end(
      JSON.stringify({
        streams: [
          {
            index: 0,
            codec_type: "audio",
            tags: { title: "Synthetic description", language: "eng" },
            disposition: { visual_impaired: 1 },
          },
        ],
      }),
    );
    return output;
  },
}));

it("serves real HLS playlist and segment requests through production authorization for both listener grant types", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "hearalong-listener-hls-"));
  vi.stubEnv("HEARALONG_CONFIG_DIR", root);
  vi.stubEnv("BROWSER_AUDIO_ROOT", path.join(root, "audio"));
  vi.stubEnv("WEB_ROOT", path.join(root, "web"));
  vi.stubEnv("HEARALONG_REQUIRE_HTTPS", "0");
  vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", "");
  const workerState = path.join(root, "preparation.json");
  vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", workerState);
  const item = {
    Id: "fixture-item",
    Type: "Movie",
    Name: "Synthetic movie",
    RunTimeTicks: 15_000_000,
    Path: "/fixture/tone.ac3",
    MediaSources: [
      { Id: "fixture-media", Path: "/fixture/tone.ac3", MediaStreams: [{ Type: "Audio", Index: 0, Language: "eng" }] },
    ],
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      expect(url.origin).toBe(provider);
      if (url.pathname.endsWith("/System/Info")) return Response.json({ Id: "fixture-server" });
      if (url.pathname.endsWith("/Sessions"))
        return Response.json([
          {
            Id: "fixture-session",
            DeviceId: "fixture-tv",
            UserId: "fixture-profile",
            NowPlayingItem: item,
            PlayState: { MediaSourceId: "fixture-media", PositionTicks: 0, IsPaused: false },
          },
        ]);
      if (url.pathname.endsWith("/Users/fixture-profile"))
        return Response.json({ Id: "fixture-profile", Name: "Fixture", Policy: {} });
      if (url.pathname.endsWith("/Items")) return Response.json({ Items: [item], TotalRecordCount: 1 });
      throw new Error("Unexpected fixture request: " + url.pathname);
    }),
  );
  let app: FastifyInstance | undefined;
  try {
    await mkdir(path.join(root, "web"));
    await writeFile(
      workerState,
      JSON.stringify({
        lastCycle: Math.floor(Date.now() / 1000),
        readyCount: 1,
        records: { "/fixture/title.mkv": { reviewRequired: true, attempts: 1 } },
      }),
    );
    const [{ SetupStore }, { hashAccountPassword }, { AccountStore }, { embyConnection }, { createApp }] =
      await Promise.all([
        import("./setup/store.js"),
        import("./setup/crypto.js"),
        import("./setup/accounts.js"),
        import("./emby-connection.js"),
        import("./app.js"),
      ]);
    const store = new SetupStore(root);
    store.configuration.setup.completed = true;
    store.configuration.owner.name = "Fixture Owner";
    store.configuration.emby = {
      provider: "emby",
      url: provider,
      serverName: "Synthetic server",
      serverId: "fixture-server",
    };
    store.configuration.access = {
      userId: "fixture-profile",
      userName: "Fixture",
      allowAllDevices: true,
      allowedDevices: [],
      deviceSelectionVersion: 1,
    };
    store.configuration.mediaPaths = [{ embyPath: "/fixture", containerPath: "/fixture", readable: true }];
    store.configuration.companionAudio.sources = { embedded: true, prepared: false, separate: false };
    const password = randomBytes(24).toString("base64url");
    const digest = await hashAccountPassword(password);
    store.secrets.embyApiKey = "fixture-not-a-secret";
    store.secrets.ownerPasswordHash = digest.hash;
    store.secrets.ownerPasswordSalt = digest.salt;
    store.secrets.ownerSessionSigningKey = randomUUID();
    store.applyRuntime();
    await store.save();
    const db = new AccountStore(path.join(root, "accounts.sqlite"));
    const grantSource = embyConnection().grantSource;
    for (const [username, embyUserId, embyDeviceId] of [
      ["Profile listener", "fixture-profile", null],
      ["Device listener", null, "fixture-tv"],
    ] as const) {
      db.create(username, "listener", { grantSource, embyUserId, embyDeviceId }, digest);
    }
    db.create("Fixture Administrator", "admin", { embyUserId: null, embyDeviceId: null }, digest);
    db.close();
    app = await createApp();
    const playlist = "/api/audio/playlist.m3u8?sessionId=fixture-session&itemId=fixture-item";
    async function signIn(username: string) {
      const response = await app!.inject({ method: "POST", url: "/api/setup/login", payload: { username, password } });
      expect(response.statusCode).toBe(204);
      return { cookie: String(response.headers["set-cookie"]).split(";")[0]! };
    }
    expect((await app.inject(playlist)).statusCode).toBe(401);
    const listeners = await Promise.all(["Profile listener", "Device listener", "Fixture Owner"].map(signIn));
    const polls = await Promise.all(listeners.map(headers => app!.inject({ url: "/api/session", headers })));
    expect(polls.map(result => result.json().state)).toEqual(["ready", "ready", "ready"]);
    for (const username of ["Profile listener", "Device listener", "Fixture Owner"]) {
      const headers = await signIn(username);
      const response = await app.inject({ url: playlist, headers });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.headers["content-type"]).toMatch(/mpegurl/);
      const url = response.body.split("\n").find(line => line.startsWith("/api/audio/segment.ts?"))!;
      const segment = await app.inject({ url, headers });
      expect(segment.statusCode, segment.body.slice(0, 50)).toBe(200);
      expect(segment.headers["content-type"]).toMatch(/mp2t/);
      expect(segment.rawPayload).toEqual(tone);
      if (username !== "Fixture Owner") {
        expect(
          (
            await app.inject({
              method: "POST",
              url: "/api/session/fixture-session/control",
              headers,
              payload: { command: "pause" },
            })
          ).statusCode,
        ).toBe(403);
        expect((await app.inject({ url: "/api/media-server/health", headers })).statusCode).toBe(403);
        expect((await app.inject({ url: "/api/activity/notifications", headers })).statusCode).toBe(403);
      }
      if (username === "Device listener")
        expect((await app.inject({ url: "/api/library", headers })).statusCode).toBe(403);
      expect((await app.inject({ method: "POST", url: "/api/auth/logout", headers })).statusCode).toBe(204);
      expect((await app.inject({ url, headers })).statusCode).toBe(401);
    }
    expect(decode).toHaveBeenCalledTimes(3);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(fullFile).not.toHaveBeenCalled();
    const ownerHeaders = await signIn("Fixture Owner");
    generation++;
    expect((await app.inject({ url: "/api/session", headers: ownerHeaders })).json().state).toBe("ready");
    expect(probe).toHaveBeenCalledTimes(2);
    const otherAdmin = await signIn("Fixture Administrator");
    const notices = "/api/activity/notifications";
    vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", path.join(root, "missing-plugin-policy.json"));
    expect((await app.inject({ url: notices, headers: ownerHeaders })).json()).toEqual([]);
    vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", undefined);
    const ownerNotices = (await app.inject({ url: notices, headers: ownerHeaders })).json();
    expect(ownerNotices).toMatchObject([{ title: "Companion preparation needs review", scope: "installation" }]);
    expect((await app.inject({ url: notices, headers: otherAdmin })).json()).toEqual(ownerNotices);
    expect(
      (await app.inject({ method: "POST", url: `${notices}/${ownerNotices[0].id}/acknowledge`, headers: ownerHeaders }))
        .statusCode,
    ).toBe(204);
    expect((await app.inject({ url: notices, headers: otherAdmin })).json()).toEqual([]);
    expect(
      (await app.inject({ url: "/api/setup/companion-audio/status", headers: ownerHeaders })).json(),
    ).toMatchObject({ reviewRequired: 1 });
  } finally {
    await app?.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 20_000);
