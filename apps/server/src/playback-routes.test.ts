import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedAccount } from "@hearalong/shared";
import { config } from "./config.js";
import { registerPlaybackRoutes } from "./playback-routes.js";
import type { StatusWithSource } from "./status.js";
import { embyConnection } from "./emby-connection.js";
import type { EmbySession } from "./emby.js";
import { playbackEdition, playbackIdentity, playbackTarget } from "./playback-edition.js";
import { receiver, receiverTarget } from "./playback-test-support.js";
import { trustedProxyRanges } from "./proxy-trust.js";

const session = receiver("session", "item");
const audio = { available: true, reason: null, streamIndex: 1, streamTitle: "Fixture audio", streams: [] };
const resolved: StatusWithSource = {
  status: {
    state: "ready",
    sessionId: "session",
    deviceName: "Device",
    availableSessions: [],
    nowPlaying: {
      id: "item",
      title: "Fixture",
      subtitle: null,
      seriesName: null,
      positionMs: 0,
      durationMs: 10000,
      paused: false,
    },
    companionAudio: audio,
    televisionAudio: { selectedIndex: null, streams: [] },
    checkedAt: new Date(0).toISOString(),
  },
  source: { ...audio, path: "/fixture/audio", inputs: new Map([[1, { path: "/fixture/audio", streamIndex: 1 }]]) },
  playbackIdentity: playbackIdentity(session),
};
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((success, failure) => {
    resolve = success;
    reject = failure;
  });
  return { promise, resolve, reject };
}
const listener: ManagedAccount = {
  id: "listener",
  username: "Listener",
  role: "listener",
  enabled: true,
  owner: false,
  embyUserId: "profile",
  embyDeviceId: null,
  grantSource: "fixture-source",
};

describe("playback admission and authorization", () => {
  let app: FastifyInstance;
  let current: ManagedAccount | null;
  let revision: number;
  const deps = {
    currentStatus: vi.fn(async () => resolved),
    activePlaybackSessions: vi.fn(async (): Promise<EmbySession[]> => [session]),
    streamAudio: vi.fn(),
    ensureBrowserAudio: vi.fn(async () => "test.m4a"),
    browserAudioSegment: vi.fn(async () => Buffer.from([11, 22, 33, 44])),
    controlSession: vi.fn(),
    prepareTelevisionAudio: vi.fn(),
    verifiedEmbyUser: vi.fn(async () => ({ Id: "fixture", Name: "Fixture" })),
  };
  beforeEach(async () => {
    app = Fastify();
    session.sampledAt = performance.now();
    resolved.sampledAt = session.sampledAt;
    resolved.status.playbackTarget = await receiverTarget(session);
    current = listener;
    revision = 1;
    vi.spyOn(config, "runtimeRevision", "get").mockImplementation(() => revision);
    vi.spyOn(config, "setupComplete", "get").mockReturnValue(true);
    registerPlaybackRoutes(app, { account: () => current }, deps);
  });
  afterEach(async () => {
    await app.close();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  async function clip(index: number) {
    const response = await app.inject("/api/audio/playlist.m3u8?sessionId=session&itemId=item");
    const route = response.body.split("\n").find(line => line.startsWith("/api/audio/segment.ts"));
    if (!route) throw new Error("The audio playlist did not contain segment links.");
    return route.replace(/&segment=\d+$/, `&segment=${index}`);
  }

  it.each(["/api/session", "/api/audio", "/api/audio/file.m4a", "/api/audio/playlist.m3u8", "/api/audio/segment.ts"])(
    "blocks %s after entitlement changes during metadata lookup",
    async url => {
      deps.currentStatus.mockImplementationOnce(async () => {
        current = { ...listener, grantSource: "new-grant" };
        return resolved;
      });
      expect((await app.inject(url)).statusCode).toBe(403);
      expect(deps.streamAudio).not.toHaveBeenCalled();
      expect(deps.ensureBrowserAudio).not.toHaveBeenCalled();
      expect(deps.browserAudioSegment).not.toHaveBeenCalled();
    },
  );

  it.each(["/api/session", "/api/audio", "/api/audio/file.m4a", "/api/audio/playlist.m3u8", "/api/audio/segment.ts"])(
    "returns a retryable error on %s when the selected player has not provided timing yet",
    async url => {
      deps.currentStatus.mockResolvedValueOnce({ ...resolved, waitingForTiming: true });
      const response = await app.inject(url);
      expect(response.statusCode).toBe(503);
      expect(response.json().error).toMatch(/position and pause/);
      expect(deps.streamAudio).not.toHaveBeenCalled();
      expect(deps.ensureBrowserAudio).not.toHaveBeenCalled();
      expect(deps.browserAudioSegment).not.toHaveBeenCalled();
    },
  );

  it.each([
    { IsPaused: true },
    { PositionTicks: 0 },
    { IsPaused: false, PositionTicks: null },
    { IsPaused: true, PositionTicks: -1 },
    { IsPaused: true, PositionTicks: 5.5 },
    { IsPaused: true, PositionTicks: "0" },
    { IsPaused: "false", PositionTicks: 0 },
  ])("does not mix a previous position with incomplete listener telemetry: %j", async state => {
    deps.currentStatus.mockResolvedValueOnce({
      ...resolved,
      status: { ...resolved.status, nowPlaying: { ...resolved.status.nowPlaying!, positionMs: 92_000 } },
    });
    deps.activePlaybackSessions.mockResolvedValueOnce([
      { ...session, PlayState: { MediaSourceId: "edition", ...state } } as EmbySession,
    ]);
    const response = await app.inject("/api/session");
    expect(response.statusCode).toBe(503);
    expect(response.json().error).toMatch(/position and pause/);
    expect(response.json()).not.toHaveProperty("nowPlaying");
    expect((await app.inject("/api/session")).json().nowPlaying).toMatchObject({ positionMs: 0, paused: false });
  });

  it("will not present a delayed or out-of-order receiver check as a fresh listener position", async () => {
    vi.spyOn(performance, "now").mockReturnValue(5000);
    for (const [initial, latest] of [
      [100, 1000],
      [4000, 3500],
    ] as const) {
      deps.currentStatus.mockResolvedValueOnce({ ...resolved, sampledAt: initial });
      deps.activePlaybackSessions.mockResolvedValueOnce([{ ...session, sampledAt: latest }]);
      expect((await app.inject("/api/session")).statusCode).toBe(503);
    }
    current = { ...listener, role: "admin" };
    deps.currentStatus.mockResolvedValueOnce({ ...resolved, sampledAt: 1000 });
    expect((await app.inject("/api/session")).statusCode).toBe(503);
  });

  it.each([
    ["admin", false, 30000, 1700],
    ["listener", true, 51000, 120],
    ["listener", false, 9000, 120],
  ] as const)(
    "keeps the authorized %s sample and its actual age after a seek or pause (%s)",
    async (role, paused, expected, age) => {
      current = { ...listener, role };
      let clock = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      deps.currentStatus.mockImplementationOnce(async () => {
        clock = 1800;
        return {
          ...resolved,
          sampledAt: 100,
          status: { ...resolved.status, nowPlaying: { ...resolved.status.nowPlaying!, positionMs: 30000 } },
        };
      });
      if (role === "listener")
        deps.activePlaybackSessions.mockImplementationOnce(async () => {
          clock = 2100;
          return [
            {
              ...session,
              sampledAt: 1980,
              PlayState: { ...session.PlayState, PositionTicks: expected * 10_000, IsPaused: paused },
            },
          ];
        });
      const response = await app.inject("/api/session");
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({
        serverElapsedMs: clock,
        positionSampleAgeMs: age,
        nowPlaying: { paused, positionMs: expected },
      });
      expect(response.json()).not.toHaveProperty("sampledAt");
    },
  );

  it.each([
    [1, 1],
    [99, null],
  ] as const)("reports the verified TV track (%s), pause and position together", async (index, expected) => {
    deps.activePlaybackSessions.mockResolvedValueOnce([
      {
        ...session,
        PlayState: { ...session.PlayState, AudioStreamIndex: index, IsPaused: true, PositionTicks: 80_000_000 },
      },
    ]);
    const response = await app.inject("/api/session");
    expect(response.json()).toMatchObject({
      nowPlaying: { positionMs: 8000, paused: true },
      televisionAudio: { selectedIndex: expected, streams: [{ index: 0 }, { index: 1 }] },
    });
  });

  it.each([
    ["", 8000],
    ["?startMs=0", 0],
    ["?startMs=1500", 1500],
  ] as const)("uses the last confirmed live position unless given an explicit start: %s", async (query, expected) => {
    vi.spyOn(performance, "now").mockReturnValue(5000);
    deps.currentStatus.mockResolvedValueOnce({ ...resolved, sampledAt: 100 });
    deps.activePlaybackSessions.mockResolvedValueOnce([
      { ...session, sampledAt: 4900, PlayState: { ...session.PlayState, PositionTicks: 80_000_000 } },
    ]);
    deps.streamAudio.mockImplementationOnce((reply: FastifyReply) => reply.send("audio"));
    expect((await app.inject("/api/audio" + query)).statusCode).toBe(200);
    expect(deps.streamAudio).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      resolved.source,
      expected,
      undefined,
      listener.id,
    );
  });

  it("describes the whole seekable timeline without converting any audio", async () => {
    const response = await app.inject("/api/audio/playlist.m3u8?sessionId=session&itemId=item&startMs=9700");
    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.body).toContain("#EXT-X-START:TIME-OFFSET=9.700,PRECISE=YES");
    expect(response.body).toMatch(
      /#EXTINF:9\.600,\n\/api\/audio\/segment\.ts\?sessionId=session&itemId=item&streamIndex=1&playing=[a-f0-9]{64}&segment=0/,
    );
    expect(response.body).toContain("#EXTINF:0.400,\n");
    expect(response.body).toContain("#EXT-X-ENDLIST");
    expect(deps.browserAudioSegment).not.toHaveBeenCalled();
    expect(deps.ensureBrowserAudio).not.toHaveBeenCalled();
  });

  it("converts only the requested segment, clamps the tail, and supports byte ranges", async () => {
    const url = await clip(1);
    const response = await app.inject({ url, headers: { range: "bytes=1-2" } });
    expect(response.statusCode).toBe(206);
    expect(response.rawPayload).toEqual(Buffer.from([22, 33]));
    expect(response.headers["content-range"]).toBe("bytes 1-2/4");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(deps.browserAudioSegment).toHaveBeenCalledExactlyOnceWith(
      { type: "segment", input: "/fixture/audio", stream: 1, start: 9600, duration: 400 },
      "listener",
      expect.any(AbortSignal),
    );
    expect((await app.inject(url.replace("segment=1", "segment=2"))).statusCode).toBe(416);
    expect((await app.inject(url.replace("segment=1", "segment=1.5"))).statusCode).toBe(400);
    expect(deps.browserAudioSegment).toHaveBeenCalledOnce();
    expect(deps.ensureBrowserAudio).not.toHaveBeenCalled();
  });

  it("rechecks authorization before serving a generated segment", async () => {
    const url = await clip(0);
    deps.browserAudioSegment.mockImplementationOnce(async () => {
      current = null;
      return Buffer.from([11, 22]);
    });
    const response = await app.inject(url);
    expect(response.statusCode).toBe(403);
    expect(response.headers["content-type"]).toContain("application/json");
  });

  it("rejects a stale playlist rendition even when the item ID has not changed", async () => {
    const url = await clip(0);
    deps.currentStatus.mockResolvedValueOnce({
      ...resolved,
      source: {
        ...resolved.source,
        path: "/fixture/changed",
        inputs: new Map([[1, { path: "/fixture/changed", streamIndex: 1 }]]),
      },
    });
    expect((await app.inject(url)).statusCode).toBe(409);
    expect(deps.browserAudioSegment).not.toHaveBeenCalled();
  });

  it.each(["file.m4a", "segment.ts"])("withholds %s when the path changes under the same source ID", async mode => {
    const url = mode === "segment.ts" ? await clip(0) : "/api/audio/file.m4a?sessionId=session&itemId=item";
    const replace = () => deps.activePlaybackSessions.mockResolvedValueOnce([receiver("session", "item", "/new.mkv")]);
    if (mode === "segment.ts")
      deps.browserAudioSegment.mockImplementationOnce(async () => {
        replace();
        return Buffer.from("old bytes");
      });
    else
      deps.ensureBrowserAudio.mockImplementationOnce(async () => {
        replace();
        return "test.m4a";
      });
    const result = await app.inject(url);
    expect(result.statusCode).toBe(409);
    expect(result.json().error).toContain("Rejoin");
    expect(result.body).not.toContain("old bytes");
  });

  it("withholds a converted segment after a same-item cut change without a media source ID", async () => {
    const unlabelled = (Path: string) => ({
      ...session,
      PlayState: { PositionTicks: 0, IsPaused: false },
      NowPlayingItem: {
        Id: "item",
        MediaSources: [{ Path, MediaStreams: [{ Index: 1, Type: "Audio" }] }],
      },
    });
    const original = unlabelled("/original.mkv");
    const connection = embyConnection();
    const target = playbackTarget(connection, original, await playbackEdition(original, connection, true));
    const initial = {
      ...resolved,
      playbackIdentity: playbackIdentity(original),
      status: { ...resolved.status, playbackTarget: target },
    };
    deps.currentStatus.mockResolvedValueOnce(initial).mockResolvedValueOnce(initial);
    deps.activePlaybackSessions.mockResolvedValueOnce([original]);
    const url = await clip(0);
    deps.browserAudioSegment.mockImplementationOnce(async () => {
      deps.activePlaybackSessions.mockResolvedValueOnce([unlabelled("/replacement.mkv")]);
      return Buffer.from([11, 22]);
    });
    const response = await app.inject(url);
    expect(response.statusCode).toBe(409);
    expect(response.headers["content-type"]).toContain("application/json");
    expect(deps.browserAudioSegment).toHaveBeenCalledOnce();
  });

  it.each(["logout", "provider-change", "item-change"])("does not deliver a prepared file after %s", async mode => {
    deps.ensureBrowserAudio.mockImplementationOnce(async () => {
      if (mode === "logout") current = null;
      if (mode === "provider-change") revision++;
      return "test.m4a";
    });
    if (mode === "item-change")
      deps.activePlaybackSessions.mockResolvedValueOnce([{ ...session, NowPlayingItem: { Id: "next-item" } }]);
    const response = await app.inject("/api/audio/file.m4a?sessionId=session&itemId=item");
    expect(response.statusCode).toBe(mode === "item-change" ? 409 : 403);
    expect(response.body).not.toContain("test.m4a");
  });

  it("coalesces provider diagnostics without coupling them to app health", async () => {
    const forbidden = await app.inject("/api/media-server/health");
    expect(forbidden.statusCode).toBe(403);
    current = { ...listener, role: "admin" };
    const result = deferred<{ Id: string; Name: string }>();
    const started = deferred<void>();
    deps.verifiedEmbyUser.mockImplementationOnce(() => {
      started.resolve();
      return result.promise;
    });
    const requests = Array.from({ length: 15 }, () => app.inject("/api/media-server/health"));
    await started.promise;
    result.resolve({ Id: "ok", Name: "Fixture" });
    expect((await Promise.all(requests)).every(response => response.statusCode === 200)).toBe(true);
    expect((await app.inject("/api/media-server/health")).statusCode).toBe(200);
    expect(deps.verifiedEmbyUser).toHaveBeenCalledOnce();
    revision++;
    deps.verifiedEmbyUser.mockRejectedValueOnce(new Error("Fixture provider offline"));
    expect((await app.inject("/api/media-server/health")).statusCode).toBe(503);
    const health = await app.inject("/api/health");
    expect(health.statusCode).toBe(503);
    expect(health.json()).toEqual({
      status: "error",
      reason: "decoder-unavailable",
      error: "The isolated media decoder is unavailable.",
    });
  });

  it.each(["file.m4a", "playlist.m3u8"])("rejects a stale edition before starting %s", async mode => {
    const response = await app.inject(
      "/api/audio/" + mode + "?sessionId=session&itemId=item&playbackTarget=" + "b".repeat(64),
    );
    expect(response.statusCode).toBe(409);
    expect(deps.ensureBrowserAudio).not.toHaveBeenCalled();
  });

  it("never sends an implicit TV track change", async () => {
    current = { ...listener, role: "admin" };
    const send = (payload: object) => app.inject({ method: "POST", url: "/api/session/session/prepare", payload });
    expect((await send({})).statusCode).toBe(400);
    expect((await send({ streamIndex: null })).statusCode).toBe(400);
    expect((await send({ streamIndex: 2 })).statusCode).toBe(400);
    expect((await send({ streamIndex: 2, playbackTarget: [] })).statusCode).toBe(400);
    expect(deps.prepareTelevisionAudio).not.toHaveBeenCalled();
    deps.prepareTelevisionAudio.mockResolvedValueOnce({ streamIndex: 2, streamTitle: "Spanish", changed: true });
    const playbackTarget = resolved.status.playbackTarget;
    expect((await send({ streamIndex: 2, playbackTarget })).json()).toMatchObject({ streamIndex: 2, changed: true });
    expect(deps.prepareTelevisionAudio).toHaveBeenCalledExactlyOnceWith(
      "session",
      2,
      playbackTarget,
      expect.any(Function),
    );
  });

  it("rejects excess work per account and recovers its slots after faults", async () => {
    const pending = deferred<StatusWithSource>();
    const started = deferred<void>();
    let inside = 0;
    for (let index = 0; index < 3; index++)
      deps.currentStatus.mockImplementationOnce(() => {
        if (++inside === 3) started.resolve();
        return pending.promise;
      });
    const requests = Array.from({ length: 3 }, () => app.inject("/api/session"));
    await started.promise;
    const busy = await app.inject("/api/session");
    expect(busy.statusCode).toBe(503);
    expect(busy.headers["retry-after"]).toBe("2");
    pending.reject(new Error("Fixture fault"));
    await Promise.all(requests);
    expect((await app.inject("/api/session")).statusCode).toBe(200);
  });
});

it("ignores forwarded identity and protocol from untrusted immediate peers", async () => {
  expect(() => trustedProxyRanges("true")).toThrow();
  expect(() => trustedProxyRanges("0.0.0.0/0")).toThrow();
  const app = Fastify({ trustProxy: trustedProxyRanges("192.0.2.0/28") });
  app.get("/", request => ({ ip: request.ip, protocol: request.protocol }));
  const headers = { "x-forwarded-for": "203.0.113.30", "x-forwarded-proto": "https" };
  expect((await app.inject({ url: "/", remoteAddress: "192.0.2.5", headers })).json()).toEqual({
    ip: "203.0.113.30",
    protocol: "https",
  });
  expect((await app.inject({ url: "/", remoteAddress: "192.0.2.50", headers })).json()).toEqual({
    ip: "192.0.2.50",
    protocol: "http",
  });
  await app.close();
});
