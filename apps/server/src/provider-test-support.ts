import { expect } from "vitest";

export const emby = "https://emby.fixture";
export const jellyfin = "https://jellyfin.fixture";
export const plex = "https://plex.fixture";
export const primaryKey = "fixture-emby-only";
export const secondaryKey = "fixture-jellyfin-only";
export const plexKey = "fixture-plex-only";

export function plexFixture(url: URL, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  expect(headers.get("X-Plex-Token")).toBe(plexKey);
  expect(headers.get("X-Emby-Token")).toBeNull();
  const reply = (data: object) => Response.json({ MediaContainer: data });
  const movie = {
    ratingKey: "42",
    type: "movie",
    title: "Plex fixture movie",
    duration: 60_000,
    Media: [
      {
        id: 5,
        Part: [{ id: 6, file: "/fixture/plex.mkv", Stream: [{ id: 7, index: 0, streamType: 2, languageCode: "eng" }] }],
      },
    ],
  };
  switch (url.pathname) {
    case "/":
      return reply({ machineIdentifier: "Plex-identity", friendlyName: "Plex fixture" });
    case "/library/sections":
      return reply({ Directory: [{ key: "1", type: "movie", title: "Movies", Location: [{ path: "/fixture" }] }] });
    case "/library/sections/1/all":
      return reply({ size: 1, offset: 0, totalSize: 1, Metadata: [movie] });
    case "/status/sessions":
      return reply({
        size: 1,
        Metadata: [
          {
            ...movie,
            viewOffset: 750,
            Session: { id: "same-session" },
            Player: { machineIdentifier: "same-device", state: "playing" },
          },
        ],
      });
    case "/clients":
      return reply({ size: 0 });
    default:
      throw Error("Unexpected Plex fixture request " + url.pathname);
  }
}

export function providerFixture(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  if (url.origin === plex) return plexFixture(url, init);
  const secondary = url.origin === jellyfin;
  expect(url.origin).toBe(secondary ? jellyfin : emby);
  const headers = new Headers(init?.headers);
  if (secondary) {
    expect(headers.get("Authorization")).toContain(secondaryKey);
    expect(headers.has("X-Emby-Token")).toBe(false);
  } else {
    expect(headers.get("X-Emby-Token")).toBe(primaryKey);
    expect(headers.has("Authorization")).toBe(false);
  }
  const label = secondary ? "Jellyfin" : "Emby";
  const profile = { Id: "same-profile", Name: "Shared spelling", Policy: {} };
  const item = {
    Id: "same-item",
    Name: label + " fixture movie",
    Type: "Movie",
    Path: "/fixture/not-present.mkv",
    MediaSources: [
      {
        Id: "same-media-source",
        Path: "/fixture/not-present.mkv",
        MediaStreams: [{ Type: "Audio", Language: "eng", Index: 0 }],
      },
    ],
  };
  if (url.pathname.endsWith("/System/Info"))
    return Response.json({ Id: label + "-identity", ServerName: label + " fixture", ProductName: label });
  if (url.pathname.endsWith("/Users")) return Response.json([profile]);
  if (url.pathname.endsWith("/Users/same-profile")) return Response.json(profile);
  if (url.pathname.endsWith("/Library/VirtualFolders"))
    return Response.json([{ Name: "Movies", Locations: ["/fixture"] }]);
  if (url.pathname.endsWith("/Sessions"))
    return Response.json([
      {
        Id: "same-session",
        UserId: profile.Id,
        DeviceId: "same-device",
        DeviceName: label + " TV",
        NowPlayingItem: item,
        PlayState: { MediaSourceId: "same-media-source", PositionTicks: 0, IsPaused: false },
        SupportsRemoteControl: true,
      },
    ]);
  if (url.pathname.includes("/Sessions/same-session/Playing/")) return new Response(null, { status: 204 });
  if (url.pathname.endsWith("/Items")) return Response.json({ Items: [item], TotalRecordCount: 1 });
  throw new Error("Unexpected provider request: " + url.pathname);
}
