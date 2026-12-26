import { afterEach, describe, expect, it, vi } from "vitest";
import { config } from "./config.js";
import { activePlaybackSessions, itemDetails, libraryItems } from "./emby.js";
import { controlSession, prepareTelevisionAudio } from "./playback-control.js";
import { playbackEdition, playbackTarget } from "./playback-edition.js";
import { embyConnection } from "./emby-connection.js";
import { visibleEmbyLibrary } from "./library-scope.js";
import { currentStatus } from "./status.js";
import { localMediaPath } from "./media.js";

const server = "http://jellyfin.test/server";
const profile = "b8aaf13b45e8450f82a9499ec52eecd1";
const movie = {
  Id: "04078418e00c4ca08ea82d1baeb32da3",
  Name: "Fixture movie",
  Path: "/fixture/movie.mkv",
  MediaStreams: [
    { Index: 1, Type: "Audio", Language: "eng" },
    { Index: 2, Type: "Audio", Language: "eng", Title: "Audio Description" },
  ],
};

function useJellyfin() {
  vi.spyOn(config, "mediaProvider", "get").mockReturnValue("jellyfin");
  vi.spyOn(config, "embyUrl", "get").mockReturnValue(server);
  vi.spyOn(config, "embyApiKey", "get").mockReturnValue("fixture-key");
  vi.spyOn(config, "embyUserId", "get").mockReturnValue(profile);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Jellyfin connection", () => {
  it("normalizes Jellyfin 12 camel-case media metadata", async () => {
    useJellyfin();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          id: "movie",
          mediaSources: [
            {
              id: "main",
              path: "/fixture/movie.mkv",
              mediaStreams: [{ index: 2, type: "Audio", language: "eng", isVisualImpaired: true }],
            },
          ],
        }),
      ),
    );
    expect(await itemDetails("movie")).toMatchObject({
      Id: "movie",
      MediaSources: [{ Id: "main", MediaStreams: [{ Index: 2, IsVisualImpaired: true }] }],
    });
  });
  it("uses a profile query for metadata and Browse without falling back to an unscoped request", async () => {
    useJellyfin();
    let enabled = true;
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      expect(new Headers(init?.headers).get("Authorization")).toContain('Token="fixture-key"');
      expect(new Headers(init?.headers).has("X-Emby-Token")).toBe(false);
      expect(init?.redirect).toBe("error");
      if (url.pathname === "/server/Users/" + profile)
        return Response.json({ Id: profile, Policy: { IsDisabled: !enabled } });
      expect(url.searchParams.get("userId")).toBe(profile);
      if (url.pathname === "/server/Items/" + movie.Id) return Response.json(movie);
      expect(url.pathname).toBe("/server/Items");
      return Response.json({ Items: [movie], TotalRecordCount: 1 });
    });
    vi.stubGlobal("fetch", fetcher);
    expect(await itemDetails(movie.Id)).toEqual(movie);
    expect(await libraryItems()).toEqual([movie]);
    expect(JSON.parse((await visibleEmbyLibrary(profile)).encodedIds)).toEqual(["jellyfin:" + movie.Id]);
    enabled = false;
    fetcher.mockClear();
    await expect(visibleEmbyLibrary(profile)).rejects.toThrow("Jellyfin profile is disabled");
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("sends the full audio command and rejects remote control for a client that cannot accept it", async () => {
    useJellyfin();
    let supportsRemote = true;
    const commands: Array<{ path: string; body?: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const path = new URL(String(input)).pathname;
        if (path === "/server/Sessions")
          return Response.json([
            {
              Id: "session",
              UserId: profile,
              DeviceName: "Fixture device",
              NowPlayingItem: { ...movie, MediaSources: [{ MediaStreams: movie.MediaStreams }] },
              PlayState: { AudioStreamIndex: 2, PositionTicks: 0, IsPaused: false },
              SupportsRemoteControl: supportsRemote,
              SupportedCommands: ["SetAudioStreamIndex"],
            },
          ]);
        commands.push({ path, body: init?.body == null ? null : String(init.body) });
        return new Response(null, { status: 204 });
      }),
    );
    const session = (await activePlaybackSessions())[0]!;
    const target = playbackTarget(embyConnection(), session, await playbackEdition(session, embyConnection()));
    await expect(prepareTelevisionAudio("session", 1, target)).resolves.toMatchObject({
      streamIndex: 1,
      changed: true,
    });
    await controlSession("session", { command: "pause", playbackTarget: target });
    expect(commands).toEqual([
      {
        path: "/server/Sessions/session/Command",
        body: JSON.stringify({ Name: "SetAudioStreamIndex", Arguments: { Index: "1" } }),
      },
      { path: "/server/Sessions/session/Playing/Pause", body: null },
    ]);
    supportsRemote = false;
    await expect(controlSession("session", { command: "unpause", playbackTarget: target })).rejects.toThrow(
      "not available",
    );
    await expect(prepareTelevisionAudio("session", 1, target)).rejects.toThrow("cannot switch audio tracks");
    expect(commands).toHaveLength(2);
    expect(embyConnection("emby", server, "fixture-key").grantSource).not.toBe(embyConnection().grantSource);
  });

  it("maps different container paths using the most specific root and rejects traversal", () => {
    vi.spyOn(config, "mediaPathMappings", "get").mockReturnValue([
      { embyPath: "/library", containerPath: "/media/general", readable: true },
      { embyPath: "/library/movies", containerPath: "/media/movies", readable: true },
    ]);
    expect(localMediaPath("/library/movies/movie.mkv")).toBe("/media/movies/movie.mkv");
    expect(localMediaPath("/library/movies/../private.mkv")).toBeNull();
    expect(localMediaPath("/library-other/private.mkv")).toBeNull();
  });

  it.each(["emby", "jellyfin"] as const)(
    "requires a complete and timely %s sample before joining or sending remote commands",
    async provider => {
      useJellyfin();
      vi.spyOn(config, "mediaProvider", "get").mockReturnValue(provider);
      vi.spyOn(config, "mediaServerId", "get").mockReturnValue("");
      let clock = 100;
      let delay = 0;
      vi.spyOn(performance, "now").mockImplementation(() => clock);
      let state: object = { PositionTicks: 0, IsPaused: false };
      const requests = vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        expect(url.pathname.endsWith("/Sessions")).toBe(true);
        clock += delay;
        return Response.json([
          {
            Id: "session",
            DeviceName: "Fixture TV",
            NowPlayingItem: { ...movie, MediaSources: [{ Path: movie.Path, MediaStreams: movie.MediaStreams }] },
            PlayState: state,
            SupportedCommands: ["SetAudioStreamIndex"],
          },
        ]);
      });
      vi.stubGlobal("fetch", requests);
      const first = await currentStatus("session");
      expect(first.status.nowPlaying).toMatchObject({ positionMs: 0, paused: false });
      const playbackTarget = first.status.playbackTarget!;
      for (const sample of [
        { IsPaused: true },
        { PositionTicks: 0 },
        { IsPaused: false, PositionTicks: null },
        { IsPaused: "true", PositionTicks: 0 },
        { IsPaused: false, PositionTicks: -1 },
        { IsPaused: true, PositionTicks: "0" },
      ]) {
        state = sample;
        const result = await currentStatus("session");
        expect(result.waitingForTiming).toBe(true);
        expect(result.status.nowPlaying).toBeNull();
        expect(result.status.playbackTarget).toBeUndefined();
        expect(result.source.available).toBe(false);
        await expect(controlSession("session", { command: "pause", playbackTarget })).rejects.toMatchObject({
          status: 503,
        });
        await expect(prepareTelevisionAudio("session", 1, playbackTarget)).rejects.toMatchObject({ status: 503 });
      }
      state = { PositionTicks: 30_000_000, IsPaused: true };
      delay = 4000;
      expect((await currentStatus("session")).status.nowPlaying).toBeNull();
      await expect(controlSession("session", { command: "pause", playbackTarget })).rejects.toMatchObject({
        status: 503,
      });
      delay = 0;
      expect((await currentStatus("session")).status.nowPlaying).toMatchObject({ positionMs: 3000, paused: true });
    },
  );

  it.each(["emby", "jellyfin"] as const)(
    "enforces the %s device IDs, current profile policy, and server identity",
    async provider => {
      useJellyfin();
      vi.spyOn(config, "mediaProvider", "get").mockReturnValue(provider);
      vi.spyOn(config, "mediaServerId", "get").mockReturnValue("configured-server");
      const allow = vi.spyOn(config, "allowedPlaybackDevices", "get").mockReturnValue(new Set(["permitted"]));
      let disabled = false;
      let identity = "configured-server";
      const sessions = ["permitted", "excluded"].map(id => ({
        Id: id,
        DeviceId: id,
        UserId: profile,
        DeviceName: "Same display name",
        NowPlayingItem: movie,
        SupportedCommands: ["SetAudioStreamIndex"],
        SupportsRemoteControl: true,
      }));
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL | Request) => {
          const { pathname } = new URL(String(input));
          if (pathname.endsWith("/System/Info")) return Response.json({ Id: identity });
          if (pathname.endsWith("/Users/" + profile))
            return Response.json({ Id: profile, Policy: { IsDisabled: disabled } });
          if (pathname.endsWith("/Sessions")) return Response.json(sessions);
          throw new Error("Unexpected provider mutation");
        }),
      );
      const listener = {
        id: "listener",
        username: "Fixture",
        role: "listener" as const,
        enabled: true,
        owner: false,
        embyUserId: profile,
        embyDeviceId: null,
        grantSource: embyConnection().grantSource,
      };
      vi.stubEnv("PLAYBACK_DEVICE_PATTERN", ".*");
      expect((await activePlaybackSessions(listener)).map(session => session.Id)).toEqual(["permitted"]);
      await expect(controlSession("excluded", { command: "pause", playbackTarget: "stale" })).rejects.toThrow(
        "not available",
      );
      await expect(prepareTelevisionAudio("excluded", 1, "stale")).rejects.toThrow("no longer playing");
      allow.mockReturnValue(new Set());
      expect(await activePlaybackSessions(listener)).toEqual([]);
      allow.mockReturnValue(null);
      disabled = true;
      expect(await activePlaybackSessions(listener)).toEqual([]);
      const denied = await currentStatus("permitted", listener);
      expect(denied.status).toMatchObject({
        state: "unavailable",
        nowPlaying: null,
        sessionId: null,
        availableSessions: [],
        companionAudio: { available: false, reason: expect.stringMatching(/profile is disabled.*administrator/) },
      });
      expect(denied.source.path).toBeNull();
      disabled = false;
      expect((await currentStatus("absent", listener)).status.state).toBe("idle");
      expect(await activePlaybackSessions(listener)).toHaveLength(2);
      identity = "replacement-server";
      await expect(activePlaybackSessions(listener)).rejects.toThrow("identity changed");
    },
  );
});
