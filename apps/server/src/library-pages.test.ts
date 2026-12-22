import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaProvider } from "@hearalong/shared";
import { libraryItems } from "./emby.js";
import { embyConnection } from "./emby-connection.js";
import { LibraryCatalog } from "./library.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

function fixture(provider: MediaProvider, mode: "known" | "unknown" | "oversized" | "early" | "repeated" | "denied") {
  const offsets: number[] = [];
  const limits: number[] = [];
  const plex = provider === "plex";
  const fetcher = vi.fn(async (input: string) => {
    const { pathname, searchParams } = new URL(input);
    if (pathname === "/library/sections")
      return Response.json({ MediaContainer: { Directory: [{ type: "movie", key: "1" }] } });
    const offset = Number(searchParams.get(plex ? "X-Plex-Container-Start" : "StartIndex"));
    const limit = Number(searchParams.get(plex ? "X-Plex-Container-Size" : "Limit"));
    offsets.push(offset);
    limits.push(limit);
    if (mode === "oversized" && offsets.length === 1)
      return new Response("{}", { headers: { "content-length": "5000000" } });
    if (mode === "denied") return new Response(null, { status: 403 });
    const size = mode === "early" && offset ? 0 : Math.max(0, Math.min(100, limit, 250 - offset));
    const total = mode === "unknown" ? undefined : 250;
    const rows = Array.from({ length: size }, (_, index) => {
      const id = String((mode === "repeated" ? 0 : offset) + index + 1);
      return plex
        ? { ratingKey: id, type: "movie", title: "Movie " + id }
        : { Id: id, Type: "Movie", Name: "Movie " + id };
    });
    return Response.json(
      plex
        ? { MediaContainer: { offset, size, totalSize: total, Metadata: rows } }
        : { Items: rows, TotalRecordCount: total, StartIndex: offset },
    );
  });
  vi.stubGlobal("fetch", fetcher);
  return {
    offsets,
    limits,
    read: () => libraryItems(embyConnection(provider, "https://example.test", "fixture", ""), "user"),
  };
}

describe.each(["emby", "jellyfin", "plex"] as const)("%s catalog paging", provider => {
  it.each(["known", "unknown", "oversized"] as const)("collects all capped pages with %s length", async mode => {
    const run = fixture(provider, mode);
    const rows = await run.read();
    expect(rows.map(row => row.Id)).toEqual(Array.from({ length: 250 }, (_, index) => String(index + 1)));
    const expected = [0, 100, 200];
    if (mode === "unknown") expected.push(250);
    if (mode === "oversized") {
      expected.unshift(0);
      expect(run.limits[1]).toBeLessThan(run.limits[0]!);
    }
    expect(run.offsets).toEqual(expected);
  });

  it("does not retry access failures with smaller pages", async () => {
    const run = fixture(provider, "denied");
    await expect(run.read()).rejects.toThrow("403");
    expect(run.offsets).toEqual([0]);
  });

  it.each(["early", "repeated"] as const)("preserves the last published generation after an %s page", async mode => {
    const loadItems = vi
      .fn(fixture(provider, mode).read)
      .mockResolvedValueOnce([{ Id: "old", Type: "Movie", Name: "Previously published", Path: "/movie.mkv" }]);
    const catalog = new LibraryCatalog(":memory:", {
      loadItems,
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
      const before = catalog.query({ primaryLanguage: "*" });
      expect(before.items).toHaveLength(1);
      await expect(catalog.refresh()).rejects.toThrow(/incomplete library|library changed/);
      const after = catalog.query({ primaryLanguage: "*" });
      expect(after.catalogRevision).toEqual(before.catalogRevision);
      expect(after.items).toEqual(before.items);
    } finally {
      catalog.close();
    }
  });
});
