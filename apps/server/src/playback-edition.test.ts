import { afterEach, describe, expect, it, vi } from "vitest";
import { playbackEdition, playbackTarget, verifiedReceiver } from "./playback-edition.js";
import type { EmbyConnection } from "./emby-connection.js";
import type { EmbySession } from "./emby.js";

const sources = [
  { Id: "a", Path: "/media/edition-a.mkv", RunTimeTicks: 100_000, MediaStreams: [{ Index: 1, Type: "Audio" }] },
  { Id: "b", Path: "/media/edition-b.mkv", RunTimeTicks: 150_000, MediaStreams: [{ Index: 4, Type: "Audio" }] },
];
const full = { Id: "movie", Path: sources[0]!.Path, RunTimeTicks: 100_000, MediaSources: sources };
const session: EmbySession = {
  Id: "session",
  UserId: "watcher",
  NowPlayingItem: full,
  PlayState: { MediaSourceId: "b" },
};

describe.each(["emby", "jellyfin"] as const)("%s playback edition", provider => {
  const connection: EmbyConnection = {
    provider,
    url: "https://media.example",
    apiKey: "fixture",
    profileId: "default-profile",
    source: "test",
    grantSource: "test",
    serverId: "",
  };
  afterEach(() => vi.unstubAllGlobals());

  it("binds opaque track selections to one server and edition, not the position or selected track", async () => {
    const edition = await playbackEdition(session, connection);
    const key = playbackTarget(connection, session, edition);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(playbackTarget({ ...connection, grantSource: "other-server" }, session, edition)).not.toBe(key);
    const later = { ...session, PlayState: { ...session.PlayState, PositionTicks: 99_000, AudioStreamIndex: 2 } };
    expect(playbackTarget(connection, later, edition)).toBe(key);
    const noSourceId = { ...session, PlayState: {} };
    const original = await playbackEdition(
      { ...noSourceId, NowPlayingItem: { ...full, MediaSources: [sources[0]!] } },
      connection,
    );
    expect(playbackTarget(connection, noSourceId, original)).not.toBe(playbackTarget(connection, noSourceId, edition));
  });

  it("keeps path, runtime and tracks on the exact inline edition", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await playbackEdition(session, connection, true)).toMatchObject({
      mediaPath: sources[1]!.Path,
      durationTicks: 150_000,
      streams: [{ Index: 4 }],
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not fall back to an admin profile while rechecking a shared device", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    const device = { Id: "session", NowPlayingItem: { Id: "movie", Path: "/media/original.mkv" } };
    const target = playbackTarget(connection, device, await playbackEdition(device, connection, true));
    expect(await verifiedReceiver(connection, device, target, true)).toMatchObject({ session: device });
    const replacement = { ...device, NowPlayingItem: { Id: "movie", Path: "/media/other.mkv" } };
    expect(await verifiedReceiver(connection, replacement, target, true)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects a fresh live path that conflicts with stale catalog metadata", async () => {
    const item = { ...full, MediaSources: [sources[0]!] };
    const original = { ...session, PlayState: {}, NowPlayingItem: item };
    const target = playbackTarget(connection, original, await playbackEdition(original, connection, true));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(item)),
    );
    const replacement = { ...original, NowPlayingItem: { Id: item.Id, Path: "/media/other.mkv" } };
    expect(await verifiedReceiver(connection, replacement, target, true)).toBeNull();
  });

  it("checks the selected path, not a different cut's top-level path, even when a source ID is reused", async () => {
    const target = playbackTarget(connection, session, await playbackEdition(session, connection, true));
    expect(await verifiedReceiver(connection, session, target, true)).toMatchObject({ session });
    const fetcher = vi.fn(async () => Response.json(full));
    vi.stubGlobal("fetch", fetcher);
    const alternate = { Id: "b", Path: "/media/replaced.mkv" };
    for (const source of [alternate, { ...alternate, MediaStreams: sources[1]!.MediaStreams }]) {
      const replacement = { ...session, NowPlayingItem: { ...full, MediaSources: [sources[0]!, source] } };
      expect(await verifiedReceiver(connection, replacement, target, true)).toBeNull();
    }
    expect(fetcher).toHaveBeenCalledOnce();
    const unknown = { ...session, UserId: "", NowPlayingItem: { Id: full.Id } };
    expect(await verifiedReceiver(connection, unknown, target, true)).toBeNull();
  });

  it("uses at most one detail request under the session's own profile", async () => {
    const fetcher = vi.fn(async (_input: string) => Response.json(full));
    vi.stubGlobal("fetch", fetcher);
    const partial = { ...session, NowPlayingItem: { ...full, MediaSources: [sources[0]!] } };
    expect((await playbackEdition(partial, connection, true))?.mediaPath).toBe(sources[1]!.Path);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetcher.mock.calls[0]?.[0]));
    if (provider === "jellyfin") expect(url.searchParams.get("userId")).toBe("watcher");
    else expect(url.pathname).toContain("/Users/watcher/Items/");
  });

  it("rejects unknown or ambiguous editions but accepts a single no-ID source", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(full)),
    );
    expect(await playbackEdition({ ...session, PlayState: { MediaSourceId: "missing" } }, connection)).toBeNull();
    expect(await playbackEdition({ ...session, PlayState: {} }, connection)).toBeNull();
    const { Path, RunTimeTicks, MediaStreams } = sources[1]!;
    const legacy = {
      ...session,
      PlayState: {},
      NowPlayingItem: { ...full, MediaSources: [{ Path, RunTimeTicks, MediaStreams }] },
    };
    expect((await playbackEdition(legacy, connection))?.mediaPath).toBe(sources[1]!.Path);
    expect(
      await playbackEdition(
        { ...session, UserId: "", NowPlayingItem: { ...full, MediaSources: [sources[0]!] } },
        connection,
        true,
      ),
    ).toBeNull();
  });
});
