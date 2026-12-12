import { afterEach, describe, expect, it, vi } from "vitest";
import { playbackEdition } from "./playback-edition.js";
import type { EmbyConnection } from "./emby-connection.js";
import type { EmbySession } from "./emby.js";

const sources = [
  { Id: "a", Path: "/media/edition-a.mkv", RunTimeTicks: 100_000, MediaStreams: [{ Index: 1, Type: "Audio" }] },
  { Id: "b", Path: "/media/edition-b.mkv", RunTimeTicks: 150_000, MediaStreams: [{ Index: 4, Type: "Audio" }] },
];
const full = { Id: "movie", Path: sources[0]!.Path, RunTimeTicks: 100_000, MediaSources: sources };
const session: EmbySession = { Id: "session", UserId: "watcher", NowPlayingItem: full, PlayState: { MediaSourceId: "b" } };

describe.each(["emby", "jellyfin"] as const)("%s playback edition", provider => {
  const connection: EmbyConnection = { provider, url: "https://media.example", apiKey: "fixture",
    profileId: "default-profile", source: "test", grantSource: "test", serverId: "" };
  afterEach(() => vi.unstubAllGlobals());

  it("keeps path, runtime and tracks on the exact inline edition", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    expect(await playbackEdition(session, connection, true)).toMatchObject({
      mediaPath: sources[1]!.Path, durationTicks: 150_000, streams: [{ Index: 4 }],
    });
    expect(fetcher).not.toHaveBeenCalled();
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
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(full)));
    expect(await playbackEdition({ ...session, PlayState: { MediaSourceId: "missing" } }, connection)).toBeNull();
    expect(await playbackEdition({ ...session, PlayState: {} }, connection)).toBeNull();
    const { Path, RunTimeTicks, MediaStreams } = sources[1]!;
    const legacy = { ...session, PlayState: {}, NowPlayingItem: { ...full, MediaSources: [{ Path, RunTimeTicks, MediaStreams }] } };
    expect((await playbackEdition(legacy, connection))?.mediaPath).toBe(sources[1]!.Path);
    expect(await playbackEdition({ ...session, UserId: "", NowPlayingItem: { ...full, MediaSources: [sources[0]!] } }, connection, true)).toBeNull();
  });
});
