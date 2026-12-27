import { afterEach, expect, it, vi } from "vitest";
import { providerRequest } from "./emby-connection.js";
import { libraryScope, visibleEmbyLibrary } from "./library-scope.js";
import { DatabaseSync } from "node:sqlite";
import { LibraryQueries } from "./library-query.js";

vi.mock("./emby-connection.js", async importOriginal => ({
  ...(await importOriginal<typeof import("./emby-connection.js")>()),
  embyConnection: () => ({ source: "fixture-source", provider: "emby" }),
  providerItemsPath: (_connection: unknown, id: string, query: URLSearchParams) => `/Users/${id}/Items?${query}`,
  providerRequest: vi.fn(),
  verifyProviderIdentity: vi.fn(),
}));

afterEach(() => vi.clearAllMocks());

it("treats punctuation in catalog searches and scope identifiers as literal data", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(
      "CREATE TABLE library_items(id TEXT, title TEXT, series_name TEXT, season_number INTEGER, episode_number INTEGER, media_type TEXT, primary_tracks TEXT, companion_tracks TEXT)",
    );
    const insert = db.prepare(
      `INSERT INTO library_items VALUES (?, ?, NULL, NULL, NULL, 'movie', '[{"language":"eng"}]', '[]')`,
    );
    insert.run("plex:1", "O'Brien 100%_ Documentary");
    insert.run("plex:2", "O'Brien 100xY Documentary");
    const query = new LibraryQueries(db);
    const search = { primaryLanguage: "en", search: "O'Brien 100%_" };
    expect(query.page<{ id: string }>(search).rows.map(row => row.id)).toEqual(["plex:1"]);
    const scoped = libraryScope("fixture", ["plex:2", "id with 'quotes' and [brackets]"]);
    expect(query.page(search, scoped).total).toBe(0);
    expect(query.page({ primaryLanguage: "en" }, scoped).total).toBe(1);
  } finally {
    db.close();
  }
});

it("coalesces concurrent 50,000-item authorization checks but rechecks each sequential operation", async () => {
  const counts = { pages: 0, profile: 0 };
  let disabled = false,
    removedFirst = false;
  const total = 50_000;
  vi.mocked(providerRequest).mockImplementation(async (_connection, path) => {
    const url = new URL(path, "http://fixture.invalid");
    if (!url.pathname.endsWith("/Items")) {
      counts.profile++;
      return { Id: "listener", Policy: { IsDisabled: disabled } };
    }
    counts.pages++;
    const start = Number(url.searchParams.get("StartIndex"));
    const size = Number(url.searchParams.get("Limit"));
    return {
      Items: Array.from({ length: size }, (_, offset) => ({ Id: String(start + offset + Number(removedFirst)) })),
      TotalRecordCount: total,
    };
  });

  const [search, concurrent] = await Promise.all([visibleEmbyLibrary("listener"), visibleEmbyLibrary("listener")]);
  expect(search).toBe(concurrent);
  expect(JSON.parse(search.encodedIds)).toHaveLength(total);
  expect(counts).toEqual({ profile: 2, pages: 10 });
  expect((await visibleEmbyLibrary("listener")).revision).toBe(search.revision);
  expect((await visibleEmbyLibrary("listener")).revision).toBe(search.revision);
  expect(counts).toEqual({ profile: 6, pages: 30 });
  removedFirst = true;
  const changed = await visibleEmbyLibrary("listener");
  expect(changed.revision).not.toBe(search.revision);
  expect(JSON.parse(changed.encodedIds)).not.toContain("emby:0");
  disabled = true;
  await expect(visibleEmbyLibrary("listener")).rejects.toThrow("Emby profile is disabled");
  expect(counts).toEqual({ profile: 9, pages: 40 });
});

it("discards a multi-page scope when access is disabled during the read", async () => {
  let policyReads = 0;
  vi.mocked(providerRequest).mockImplementation(async (_connection, pathname) => {
    const url = new URL(pathname, "http://fixture.invalid");
    if (!url.pathname.endsWith("/Items")) return { Id: "listener", Policy: { IsDisabled: ++policyReads > 1 } };
    const start = Number(url.searchParams.get("StartIndex"));
    const size = Math.min(Number(url.searchParams.get("Limit")), 5001 - start);
    return {
      Items: Array.from({ length: size }, (_, index) => ({ Id: String(start + index) })),
      TotalRecordCount: 5001,
    };
  });
  await expect(visibleEmbyLibrary("listener")).rejects.toThrow("Emby profile is disabled");
  expect(policyReads).toBe(2);
});

it.each([1_000, 10_000, 50_000])(
  "measures sequential listener searches and page loads on %i permitted titles",
  async total => {
    let profileReads = 0;
    let itemReads = 0;
    let revokeFirst = false;
    vi.mocked(providerRequest).mockImplementation(async (_connection, pathname, options) => {
      expect(options?.signal?.aborted).toBe(false);
      const url = new URL(pathname, "http://fixture.invalid");
      if (!url.pathname.endsWith("/Items")) {
        profileReads++;
        return { Id: "listener", Policy: { IsDisabled: false } };
      }
      itemReads++;
      const start = Number(url.searchParams.get("StartIndex"));
      const count = total - Number(revokeFirst);
      const limit = Number(url.searchParams.get("Limit"));
      return {
        Items: Array.from({ length: Math.min(limit, count - start) }, (_, i) => ({
          Id: String(start + i + Number(revokeFirst)),
        })),
        TotalRecordCount: count,
      };
    });
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(
        "CREATE TABLE library_items(id TEXT, title TEXT, series_name TEXT, season_number INTEGER, episode_number INTEGER, media_type TEXT, primary_tracks TEXT, companion_tracks TEXT)",
      );
      const write = db.prepare(
        "INSERT INTO library_items VALUES(?, ?, NULL, NULL, NULL, 'movie', '[{\"language\":\"eng\"}]', '[]')",
      );
      db.exec("BEGIN");
      for (let i = 0; i < total; i++) write.run(`emby:${i}`, `Movie ${String(i).padStart(5, "0")}`);
      db.exec("COMMIT");
      const queries = new LibraryQueries(db);
      const measure = async (mode: "search" | "page") => {
        const samples: number[] = [];
        for (let i = 0; i < 20; i++) {
          const start = performance.now();
          const scope = await visibleEmbyLibrary("listener");
          const page = queries.page(
            {
              primaryLanguage: "en",
              search: mode === "search" ? `movie ${i % 10}` : "movie",
              offset: mode === "page" ? 100 : 0,
            },
            scope,
          );
          expect(page.rows.length).toBeLessThanOrEqual(100);
          samples.push(performance.now() - start);
        }
        return samples.sort((a, b) => a - b)[18]!.toFixed(1);
      };
      const search = await measure("search");
      const page = await measure("page");
      const expectedPages = Math.ceil(total / 5000);
      expect(profileReads).toBe(40 * (expectedPages > 1 ? 2 : 1));
      expect(itemReads).toBe(40 * expectedPages);
      console.info(
        `${total} titles: ${(profileReads + itemReads) / 40} provider calls per request (excluding provider identity); search p95 ${search} ms, next page p95 ${page} ms (no network latency).`,
      );
      revokeFirst = true;
      const changed = await visibleEmbyLibrary("listener");
      expect(queries.page({ primaryLanguage: "en", search: "movie 00000" }, changed).rows).toEqual([]);
    } finally {
      db.close();
    }
  },
  25_000,
);
