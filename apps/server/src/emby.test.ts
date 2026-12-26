import { afterEach, describe, expect, it, vi } from "vitest";
import {
  embyAudioStreamOptions,
  itemDetails,
  libraryItems,
  primaryImage,
  selectActivePlaybackSession,
  type EmbySession,
  verifiedEmbyUser,
} from "./emby.js";
import { playbackEdition, playbackTarget } from "./playback-edition.js";
import { prepareTelevisionAudio } from "./playback-control.js";
import { embyConnection } from "./emby-connection.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const session = (overrides: Partial<EmbySession>): EmbySession => ({
  Id: crypto.randomUUID(),
  NowPlayingItem: { Id: crypto.randomUUID(), Name: "Test item" },
  ...overrides,
});

it("rejects repeated catalog pages instead of indexing duplicate or unbounded data", async () => {
  const items = Array.from({ length: 500 }, (_, index) => ({ Id: `fixture-${index}`, Name: "Fixture" }));
  const fetcher = vi.fn(async () => Response.json({ Items: items, TotalRecordCount: 1500 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(libraryItems(embyConnection("emby", "http://fixture.test", "fixture", ""), "test")).rejects.toThrow(
    "library changed",
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
});

describe("selectActivePlaybackSession", () => {
  it("accepts playback from different Emby device types", () => {
    for (const DeviceName of ["Living Room Roku", "Bedroom Fire TV", "Chrome", "Pixel Tablet"]) {
      expect(selectActivePlaybackSession([session({ DeviceName })], /.*/i)?.DeviceName).toBe(DeviceName);
    }
  });

  it("prefers an actively playing device over a paused device", () => {
    const selected = selectActivePlaybackSession([
      session({ DeviceName: "Paused Apple TV", PlayState: { IsPaused: true } }),
      session({ DeviceName: "Playing Roku", PlayState: { IsPaused: false } }),
    ]);
    expect(selected?.DeviceName).toBe("Playing Roku");
  });

  it("supports an optional household device filter", () => {
    const selected = selectActivePlaybackSession(
      [session({ DeviceName: "Kids Roku" }), session({ DeviceName: "Living Room TV" })],
      /living room/i,
    );
    expect(selected?.DeviceName).toBe("Living Room TV");
  });

  it("honors an explicitly selected playback device", () => {
    const selected = selectActivePlaybackSession(
      [
        session({ Id: "living-room", DeviceName: "Living Room", PlayState: { IsPaused: false } }),
        session({ Id: "bedroom", DeviceName: "Bedroom", PlayState: { IsPaused: true } }),
      ],
      /.*/i,
      "bedroom",
    );

    expect(selected?.Id).toBe("bedroom");
  });

  it("does not jump to another device while the selected device changes episodes", () => {
    const selected = selectActivePlaybackSession(
      [session({ Id: "bedroom", DeviceName: "Bedroom", PlayState: { IsPaused: false } })],
      /.*/i,
      "living-room",
    );

    expect(selected).toBeNull();
  });

  it("ignores idle Emby clients", () => {
    expect(selectActivePlaybackSession([{ Id: "idle", DeviceName: "Web browser" }])).toBeNull();
  });
});

describe("verifiedEmbyUser", () => {
  it("proves the dedicated API key can access the configured Emby user", async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      expect(String(input)).toBe("http://emby.test/emby/Users/test-user");
      expect(new Headers(init?.headers).get("X-Emby-Token")).toBe("test-key");
      return new Response(JSON.stringify({ Id: "test-user", Name: "Owner", Policy: { IsDisabled: false } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(verifiedEmbyUser()).resolves.toMatchObject({ Id: "test-user", Name: "Owner" });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("rejects a disabled configured user", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              Id: "test-user",
              Name: "Owner",
              Policy: { IsDisabled: true },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      ),
    );

    await expect(verifiedEmbyUser()).rejects.toThrow("configured Emby user is unavailable");
  });
});

describe("itemDetails", () => {
  it("loads playback metadata in the configured Emby user's library", async () => {
    const fetchMock = vi.fn(
      async (_input: string | URL | Request) =>
        new Response(
          JSON.stringify({
            Id: "item-1",
            Path: "/mnt/Movies/Test/Test.mkv",
            MediaSources: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(itemDetails("item-1")).resolves.toMatchObject({ Id: "item-1" });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://emby.test/emby/Users/test-user/Items/item-1?Fields=Path,ProviderIds,MediaSources",
    );
  });
});

describe("primaryImage", () => {
  it("loads a size-limited primary image without exposing the Emby key", async () => {
    const imageBytes = new Uint8Array([1, 2, 3, 4]);
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("X-Emby-Token")).toBe("test-key");
      return new Response(imageBytes, { status: 200, headers: { "Content-Type": "image/jpeg" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(primaryImage("movie/1")).resolves.toMatchObject({
      contentType: "image/jpeg",
      bytes: Buffer.from(imageBytes),
    });
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://emby.test/emby/Items/movie%2F1/Images/Primary?maxWidth=480&quality=85",
    );
  });

  it("uses the card fallback when Emby has no primary image", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    await expect(primaryImage("missing")).resolves.toBeNull();
  });
});

describe("Emby playback track labels", () => {
  it("keeps regional languages and separate described tracks available for explicit selection", () => {
    expect(
      embyAudioStreamOptions([
        { Index: 1, Type: "Audio", Language: "en-US" },
        { Index: 2, Type: "Audio", Language: "spa", IsVisualImpaired: true },
      ]),
    ).toMatchObject([
      { index: 1, language: "en-US", audioDescription: false },
      { index: 2, language: "spa", audioDescription: true },
    ]);
  });

  it("does not misclassify a hearing-impaired flag as audio description", () => {
    const [option] = embyAudioStreamOptions([
      {
        Index: 1,
        Type: "Audio",
        Language: "eng",
        DisplayTitle: "English EAC3 5.1",
        IsHearingImpaired: true,
      },
    ]);

    expect(option?.audioDescription).toBe(false);
  });
});

describe("prepareTelevisionAudio", () => {
  it.each([
    ["episode-2", "a"],
    ["episode-1", "b"],
  ])("rejects a reused track index on %s edition %s", async (item, edition) => {
    const tv = (id: string, source: string, language: string) => ({
      Id: "apple-tv",
      SupportedCommands: ["SetAudioStreamIndex"],
      PlayState: { AudioStreamIndex: 2, MediaSourceId: source, PositionTicks: 0, IsPaused: false },
      NowPlayingItem: {
        Id: id,
        MediaSources: [
          { Id: source, Path: "/media/movie.mkv", MediaStreams: [{ Index: 1, Type: "Audio", Language: language }] },
        ],
      },
    });
    const before = tv("episode-1", "a", "eng");
    const target = playbackTarget(embyConnection(), before, await playbackEdition(before, embyConnection()));
    const fetcher = vi.fn().mockResolvedValueOnce(Response.json([tv(item, edition, "spa")]));
    vi.stubGlobal("fetch", fetcher);
    await expect(prepareTelevisionAudio("apple-tv", 1, target)).rejects.toMatchObject({ status: 409 });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("rechecks the receiver if an episode advances during metadata lookup", async () => {
    const row = {
      Id: "apple-tv",
      UserId: "user",
      SupportedCommands: ["SetAudioStreamIndex"],
      PlayState: { AudioStreamIndex: 2, MediaSourceId: "source", PositionTicks: 0, IsPaused: false },
      NowPlayingItem: { Id: "episode-1" },
    };
    const item = {
      ...row.NowPlayingItem,
      MediaSources: [
        {
          Id: "source",
          Path: "/media/fixture/movie.mkv",
          MediaStreams: [{ Index: 1, Type: "Audio", Language: "eng" }],
        },
      ],
    };
    const before = { ...row, NowPlayingItem: item };
    const target = playbackTarget(embyConnection(), before, await playbackEdition(before, embyConnection()));
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json([row]))
      .mockResolvedValueOnce(Response.json(item))
      .mockResolvedValueOnce(Response.json([{ ...row, NowPlayingItem: { Id: "episode-2" } }]));
    vi.stubGlobal("fetch", fetcher);
    await expect(prepareTelevisionAudio("apple-tv", 1, target)).rejects.toMatchObject({ status: 409 });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.map(([url]) => new URL(url).pathname)).toEqual([
      "/emby/Sessions",
      "/emby/Users/user/Items/episode-1",
      "/emby/Sessions",
    ]);
  });

  it("rejects a cut change during metadata lookup without a media source ID", async () => {
    const row = {
      Id: "apple-tv",
      UserId: "user",
      SupportedCommands: ["SetAudioStreamIndex"],
      PlayState: { AudioStreamIndex: 2, PositionTicks: 0, IsPaused: false },
      NowPlayingItem: { Id: "movie" },
    };
    const item = (Path: string) => ({
      Id: "movie",
      MediaSources: [{ Path, MediaStreams: [{ Index: 1, Type: "Audio" }] }],
    });
    const before = { ...row, NowPlayingItem: item("/media/original.mkv") };
    const target = playbackTarget(embyConnection(), before, await playbackEdition(before, embyConnection()));
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(Response.json([row]))
      .mockResolvedValueOnce(Response.json(before.NowPlayingItem))
      .mockResolvedValueOnce(Response.json([{ ...row, NowPlayingItem: item("/media/replacement.mkv") }]));
    vi.stubGlobal("fetch", fetcher);
    await expect(prepareTelevisionAudio("apple-tv", 1, target)).rejects.toMatchObject({ status: 409 });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("commands Emby to switch an active device from AD to normal English", async () => {
    const playing = {
      Id: "apple-tv",
      SupportedCommands: ["SetAudioStreamIndex"],
      PlayState: { AudioStreamIndex: 2, MediaSourceId: "source-1", PositionTicks: 0, IsPaused: false },
      NowPlayingItem: {
        Id: "movie-1",
        MediaSources: [
          {
            Id: "source-1",
            Path: "/media/fixture/movie.mkv",
            MediaStreams: [
              { Index: 1, Type: "Audio", Language: "eng", DisplayTitle: "English" },
              {
                Index: 2,
                Type: "Audio",
                Language: "eng",
                DisplayTitle: "English Audio Description",
                IsVisualImpaired: true,
              },
            ],
          },
        ],
      },
    };
    const target = playbackTarget(embyConnection(), playing, await playbackEdition(playing, embyConnection()));
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json([playing]))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(prepareTelevisionAudio("apple-tv", 1, target)).resolves.toMatchObject({
      streamIndex: 1,
      changed: true,
    });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "http://emby.test/emby/Sessions/apple-tv/Command/SetAudioStreamIndex",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ Arguments: { Index: "1" } }),
      }),
    );
  });
});
