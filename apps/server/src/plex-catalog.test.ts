import { afterEach, expect, it, vi } from "vitest";
import { embyConnection } from "./emby-connection.js";
import { LibraryCatalog } from "./library.js";
import { plexLibraryItemIds, plexLibraryItems } from "./plex.js";

const connection = embyConnection("plex", "https://plex.fixture", "fixture", "");

function sectionFixture() {
  const requests: URLSearchParams[] = [];
  const reply = (body: unknown) => Response.json({ MediaContainer: body });
  vi.stubGlobal("fetch", async (input: string) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === "/library/sections")
      return reply({
        Directory: [
          { key: "1", type: "movie" },
          { key: "2", type: "show" },
        ],
      });
    if (!/^\/library\/sections\/[12]\/all$/.test(pathname)) throw new Error("Unexpected request: " + pathname);
    requests.push(searchParams);
    const episode = searchParams.get("type") === "4";
    const ratingKey = episode ? "24" : "42";
    const part = {
      id: ratingKey,
      file: "/fixture/" + ratingKey + ".mkv",
      ...(searchParams.get("includeElements") === "Stream"
        ? { Stream: [{ id: 11, streamType: 2, index: 1, languageCode: episode ? "spa" : "eng" }] }
        : {}),
    };
    const row =
      searchParams.get("includeFields") === "ratingKey"
        ? { ratingKey }
        : { ratingKey, type: episode ? "episode" : "movie", title: ratingKey, Media: [{ Part: [part] }] };
    return reply({ size: 1, offset: 0, totalSize: 1, Metadata: [row] });
  });
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

it("indexes primary languages from Plex section streams without per-title requests", async () => {
  const requests = sectionFixture();
  const catalog = new LibraryCatalog(":memory:", {
    loadItems: () => plexLibraryItems(connection),
    resolveCompanion: async () => ({
      available: false,
      reason: null,
      streamIndex: null,
      streamTitle: null,
      streams: [],
      path: null,
    }),
  });
  try {
    await catalog.refresh();
    expect(catalog.query({ primaryLanguage: "eng" }).items.map(item => item.title)).toEqual(["42"]);
    expect(catalog.query({ primaryLanguage: "spa" }).items.map(item => item.title)).toEqual(["24"]);
    expect(catalog.query({ primaryLanguage: "fr" }).total).toBe(0);
    expect(requests.map(query => query.get("includeElements"))).toEqual(["Stream", "Stream"]);
  } finally {
    catalog.close();
  }
});

it("keeps linked listener visibility checks ID-only", async () => {
  const requests = sectionFixture();
  expect([...(await plexLibraryItemIds(connection))]).toEqual(["42", "24"]);
  expect(requests.map(query => query.get("includeFields"))).toEqual(["ratingKey", "ratingKey"]);
  expect(requests.some(query => query.has("includeElements"))).toBe(false);
});
