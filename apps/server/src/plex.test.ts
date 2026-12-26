import { afterEach, describe, expect, it, vi } from "vitest";
import { applyPersistentRuntime, config } from "./config.js";
import {
  activePlaybackSessions,
  embyAudioStreamOptions,
  hasProviderGrant,
  libraryItems,
  verifiedEmbyUser,
} from "./emby.js";
import { embyConnection, verifyProviderIdentity } from "./emby-connection.js";
import { playbackEdition, playbackTarget } from "./playback-edition.js";
import { controlSession, prepareTelevisionAudio } from "./playback-control.js";
import { plexCatalogProfile, plexSession, type PlexMetadata } from "./plex-model.js";
import { inspectEmby } from "./setup/emby-setup.js";
import { currentStatus } from "./status.js";
import type { ManagedAccount } from "@hearalong/shared";

const origin = "https://plex.fixture";
const profile = "plex-fixture-token";
const initial = {
  mediaProvider: config.mediaProvider,
  embyUrl: config.embyUrl,
  embyApiKey: config.embyApiKey,
  embyUserId: config.embyUserId,
  mediaServerId: config.mediaServerId,
  allowedPlaybackDevices: config.allowedPlaybackDevices,
};
const client = {
  machineIdentifier: "fixture-device",
  protocolCapabilities: "timeline,playback",
  name: "Fixture screen",
};
const metadata: PlexMetadata = {
  ratingKey: "42",
  type: "movie",
  title: "Fixture movie",
  duration: 150_000,
  viewOffset: 13_700,
  Session: { id: "session-plex" },
  Player: { ...client, state: "paused" },
  Media: [
    {
      id: 10,
      Part: [
        {
          id: 90,
          file: "/fiction/movie.mkv",
          Stream: [
            { id: 1000, index: 1, streamType: 2, languageCode: "eng", selected: true },
            { id: 1042, index: 5, streamType: 2, title: "English Audio Description", languageCode: "eng" },
          ],
        },
      ],
    },
  ],
};
const json = (payload: unknown) => Response.json({ MediaContainer: payload });

function fixture({
  reportedId = "root-plex",
  canControl = true,
  auth = true,
  movie = metadata,
  discover = () => {},
} = {}) {
  const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    expect(url.origin).toBe(origin);
    const headers = new Headers(init?.headers);
    expect(url.searchParams.has("X-Plex-Token")).toBe(false);
    expect(headers.get("X-Plex-Token")).toBe(profile);
    expect(headers.get("X-Emby-Token")).toBeNull();
    if (!auth) return new Response(null, { status: 401 });
    switch (url.pathname) {
      case "/":
        return json({ machineIdentifier: reportedId, friendlyName: "Fixture Plex" });
      case "/clients":
        discover();
        return canControl ? json({ Server: [client] }) : new Response(null, { status: 404 });
      case "/status/sessions":
        return json({ size: 1, Metadata: [movie] });
      case "/library/sections":
        return json({ Directory: [{ key: "1", title: "Movies", type: "movie", Location: [{ path: "/fiction" }] }] });
      case "/library/sections/1/all":
        return json({ size: 1, offset: 0, totalSize: 1, Metadata: [metadata] });
      default:
        if (!url.pathname.startsWith("/player/playback/")) throw Error("Unexpected Plex path: " + url.pathname);
        expect(headers.get("X-Plex-Target-Client-Identifier")).toBe(client.machineIdentifier);
        expect(url.searchParams.get("type")).toBe("video");
        return new Response('<Response code="200" status="OK"/>');
    }
  });
  vi.stubGlobal("fetch", fetcher);
  applyPersistentRuntime({
    mediaProvider: "plex",
    embyUrl: origin,
    embyApiKey: profile,
    embyUserId: plexCatalogProfile,
    mediaServerId: "root-plex",
    allowedPlaybackDevices: null,
  });
  return fetcher;
}

afterEach(() => {
  vi.unstubAllGlobals();
  applyPersistentRuntime(initial);
});

describe("Plex provider", () => {
  it("tests a saved server, maps library folders, and reads a real-format catalog and timeline", async () => {
    fixture();
    const result = await inspectEmby(origin, profile, "plex");
    expect(result).toMatchObject({
      serverId: "root-plex",
      serverName: "Fixture Plex",
      libraries: [{ name: "Movies", paths: ["/fiction"] }],
      devices: [{ id: client.machineIdentifier, shareable: true }],
    });
    expect(result).not.toHaveProperty("apiKey");
    expect((await verifiedEmbyUser()).Id).toBe(plexCatalogProfile);
    expect(await libraryItems()).toMatchObject([{ Id: "42", Path: "/fiction/movie.mkv" }]);
    const [session] = await activePlaybackSessions();
    expect(session?.PlayState).toMatchObject({
      PositionTicks: 137_000_000,
      IsPaused: true,
      AudioStreamIndex: 1,
      MediaSourceId: "90",
    });
    const edition = await playbackEdition(session!, embyConnection());
    expect(edition?.mediaPath).toBe("/fiction/movie.mkv");
    expect(edition?.streams?.[1]).toMatchObject({ Index: 5, ProviderStreamId: "1042" });
  });

  it("uses the configured PMS only, and sends Plex stream IDs rather than local file indexes", async () => {
    const requests = fixture();
    const session = (await activePlaybackSessions())[0]!;
    const target = playbackTarget(embyConnection(), session, await playbackEdition(session, embyConnection()));
    await controlSession("session-plex", { command: "pause", playbackTarget: target });
    await controlSession("session-plex", { command: "unpause", playbackTarget: target });
    expect(await prepareTelevisionAudio("session-plex", 5, target)).toMatchObject({ changed: true, streamIndex: 5 });
    const commands = requests.mock.calls
      .map(([url]) => new URL(url))
      .filter(url => url.pathname.startsWith("/player/"));
    expect(commands.map(url => url.pathname)).toEqual([
      "/player/playback/pause",
      "/player/playback/play",
      "/player/playback/setStreams",
    ]);
    expect(commands[2]?.searchParams.get("audioStreamID")).toBe("1042");
    const pause = { command: "pause", playbackTarget: target } as const;
    await expect(controlSession("wrong-session", pause)).rejects.toThrow("not available");
    await expect(controlSession("session-plex", pause, () => false)).rejects.toThrow("authorization changed");
    await expect(controlSession("session-plex", { ...pause, playbackTarget: "previous" })).rejects.toThrow(
      "Playback changed",
    );
    expect(requests.mock.calls.filter(([url]) => url.includes("/player/"))).toHaveLength(3);
  });

  it("timestamps playback before slow client discovery", async () => {
    let clock = 500;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      fixture({
        discover: () => {
          clock += 1500;
        },
      });
      const [session] = await activePlaybackSessions();
      expect(session?.sampledAt).toBe(500);
      expect(performance.now()).toBe(2000);
    } finally {
      now.mockRestore();
    }
  });

  it("keeps mixed Plex tracks readable but only sends addressable TV changes", async () => {
    const movie = structuredClone(metadata);
    movie.Media![0]!.Part![0]!.Stream!.push({ index: 7, streamType: 2, title: "Spanish" });
    const requests = fixture({ movie });
    const session = (await activePlaybackSessions())[0]!;
    const edition = await playbackEdition(session, embyConnection());
    const target = playbackTarget(embyConnection(), session, edition);
    const tracks = embyAudioStreamOptions(edition!.streams!, true);
    expect(tracks.map(track => track.remoteSelectable !== false)).toEqual([true, true, false]);
    expect(embyAudioStreamOptions(edition!.streams!)[2]).not.toHaveProperty("remoteSelectable");
    await expect(prepareTelevisionAudio(session.Id, 7, target)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Plex player"),
    });
    await expect(prepareTelevisionAudio(session.Id, 5, target)).resolves.toMatchObject({ changed: true });
    expect(requests.mock.calls.filter(([url]) => url.includes("/player/"))).toHaveLength(1);
  });

  it("keeps companion playback available without advertised remote control and denies profile grants", async () => {
    fixture({ canControl: false });
    const connection = embyConnection();
    const access = (user: string | null, device: string | null) =>
      ({
        role: "listener",
        embyUserId: user,
        embyDeviceId: device,
        grantSource: connection.grantSource,
      }) as ManagedAccount;
    expect(hasProviderGrant(access(plexCatalogProfile, null), connection)).toBe(false);
    expect(await activePlaybackSessions(access(plexCatalogProfile, null))).toEqual([]);
    expect(await activePlaybackSessions(access(null, "other-device"))).toEqual([]);
    const [session] = await activePlaybackSessions(access(null, "fixture-device"));
    expect(session?.SupportsRemoteControl).toBe(false);
    expect((await playbackEdition(session!, connection, true))?.mediaPath).toBe("/fiction/movie.mkv");
    await expect(controlSession("session-plex", { command: "pause", playbackTarget: "stale" })).rejects.toThrow(
      "not available",
    );
  });

  it("refuses unknown versions, multipart files, and stopped sessions", async () => {
    const edition = metadata.Media![0]!;
    const clients = new Map([[client.machineIdentifier, client]]);
    for (const row of [
      { ...metadata, Media: [edition, { ...edition, id: 11 }] },
      { ...metadata, Media: [{ ...edition, Part: [...edition.Part!, { id: 400, file: "/fiction/second.mkv" }] }] },
    ]) {
      const session = plexSession(row, clients)!;
      expect(await playbackEdition(session, embyConnection("plex"))).toBeNull();
    }
    expect(plexSession({ ...metadata, Player: { ...client, state: "stopped" } }, clients)).toBeUndefined();
  });

  it("waits for coherent Plex telemetry instead of ending the session or sending commands", async () => {
    fixture();
    const initial = await currentStatus("session-plex");
    expect(initial.status.nowPlaying).toMatchObject({ positionMs: 13700, paused: true });
    const playbackTarget = initial.status.playbackTarget!;
    const { viewOffset: _omitted, ...missing } = metadata;
    for (const movie of [
      missing,
      ...[null, -1, 1.5, "0", Number.NaN].map(viewOffset => ({ ...metadata, viewOffset }) as PlexMetadata),
      { ...metadata, Player: client },
      { ...metadata, Player: { ...client, state: "invalid" } },
    ]) {
      const requests = fixture({ movie });
      const result = await currentStatus("session-plex");
      expect(result.waitingForTiming).toBe(true);
      expect(result.status.nowPlaying).toBeNull();
      expect(result.status.playbackTarget).toBeUndefined();
      await expect(controlSession("session-plex", { command: "pause", playbackTarget })).rejects.toMatchObject({
        status: 503,
      });
      await expect(prepareTelevisionAudio("session-plex", 5, playbackTarget)).rejects.toMatchObject({ status: 503 });
      expect(requests.mock.calls.some(([url]) => url.includes("/player/"))).toBe(false);
    }
    fixture({ movie: { ...metadata, viewOffset: 0, Player: { ...client, state: "playing" } } });
    expect((await currentStatus("session-plex")).status.nowPlaying).toMatchObject({ positionMs: 0, paused: false });
  });

  it("does not control Plex when slow discovery leaves a stale position", async () => {
    let clock = 500;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const requests = fixture({
        discover: () => {
          clock += 4000;
        },
      });
      const session = (await activePlaybackSessions())[0]!;
      const target = playbackTarget(embyConnection(), session, await playbackEdition(session, embyConnection()));
      expect((await currentStatus(session.Id)).waitingForTiming).toBe(true);
      await expect(controlSession(session.Id, { command: "pause", playbackTarget: target })).rejects.toMatchObject({
        status: 503,
      });
      expect(requests.mock.calls.some(([url]) => url.includes("/player/"))).toBe(false);
    } finally {
      now.mockRestore();
    }
  });

  it("rejects a token failure and detects a server identity change before reading sessions", async () => {
    fixture({ auth: false });
    await expect(inspectEmby(origin, profile, "plex")).rejects.toThrow("Plex returned HTTP 401");
    const requests = fixture({ reportedId: "replacement" });
    await expect(verifyProviderIdentity(embyConnection())).rejects.toThrow("identity changed");
    await expect(activePlaybackSessions()).rejects.toThrow("identity changed");
    expect(requests.mock.calls.every(([url]) => url === origin + "/")).toBe(true);
  });
});
