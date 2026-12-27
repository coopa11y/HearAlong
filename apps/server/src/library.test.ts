import { describe, expect, it, vi } from "vitest";
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { LibraryCatalog, languageKey, languageLabel } from "./library.js";
import { embyConnection } from "./emby-connection.js";
import { libraryScope } from "./library-scope.js";
import { config } from "./config.js";
import { LibraryCatalogs } from "./library-catalogs.js";
import { SetupStore } from "./setup/store.js";

describe("library catalog", () => {
  it("revisions the same-sized catalog and enrichment only when the published data changes", async () => {
    let ids = ["a", "b", "c", "d"];
    let language = "spa";
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () => ids.map(Id => ({ Id, Type: "Movie", Path: "/" + Id, Name: Id })),
      resolveCompanion: async () => ({
        available: true,
        path: null,
        streamIndex: null,
        streamTitle: null,
        reason: null,
        streams: [{ index: 1, label: "Audio", language, audioDescription: false }],
      }),
    });
    const refresh = async () => {
      await catalog.refresh(true);
      return catalog.query({ primaryLanguage: "*", limit: 2 }).catalogRevision;
    };
    try {
      const original = await refresh();
      expect(original).toBeTruthy();
      expect(await refresh()).toBe(original);
      ids = ["b", "c", "d", "e"];
      const replacement = await refresh();
      expect(replacement).not.toBe(original);
      language = "fra";
      expect(await refresh()).not.toBe(replacement);
    } finally {
      catalog.close();
    }
  });

  it("rechecks companion availability for changed audio at the same path, not unrelated titles", async () => {
    let replaced = false;
    const resolveCompanion = vi.fn(async (file: string) => ({
      available: true,
      path: null,
      streamIndex: null,
      streamTitle: null,
      reason: null,
      streams: [
        { index: 1, label: "Audio", language: replaced && file === "/movie" ? "deu" : "spa", audioDescription: false },
      ],
    }));
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () =>
        ["movie", "unchanged"].map(Id => ({
          Id,
          Type: "Movie",
          Path: "/" + Id,
          MediaStreams: [{ Index: 1, Type: "Audio", Language: replaced && Id === "movie" ? "fra" : "eng" }],
        })),
      resolveCompanion,
    });
    try {
      await catalog.refresh();
      expect(catalog.query({ primaryLanguage: "en", companion: "es" }).total).toBe(2);
      resolveCompanion.mockClear();
      replaced = true;
      await catalog.refresh();
      expect(resolveCompanion.mock.calls).toEqual([["/movie"]]);
      expect(catalog.query({ primaryLanguage: "fr", companion: "es" }).total).toBe(0);
      expect(catalog.query({ primaryLanguage: "fr", companion: "de" }).total).toBe(1);
      expect(catalog.query({ primaryLanguage: "en", companion: "es" }).total).toBe(1);
    } finally {
      catalog.close();
    }
  });

  it("matches a primary and companion within the same edition without duplicating or leaking a title", async () => {
    const source = (Path: string, Language: string) => ({
      RunTimeTicks: (Path === "/cut2" ? 6_150 : 5_400) * 10_000_000,
      Path,
      MediaStreams: [{ Index: 1, Type: "Audio" as const, Language }],
    });
    const sources = [source("/cut1", "eng"), source("/cut2", "fra")];
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () => [{ Id: "editions", Type: "Movie", Name: "Two versions", MediaSources: sources }],
      resolveCompanion: async file => ({
        available: true,
        path: null,
        streamIndex: null,
        streamTitle: null,
        reason: null,
        streams: [{ index: 1, label: "Audio", language: file === "/cut1" ? "deu" : "spa", audioDescription: true }],
      }),
    });
    try {
      const filters = { primaryLanguage: "en", companion: "es", trackType: "description" } as const;
      await catalog.refresh();
      expect(catalog.query(filters).total).toBe(0);
      const matching = catalog.query({ ...filters, primaryLanguage: "fr" });
      expect(matching).toMatchObject({
        total: 1,
        items: [{ companionTracks: [{ language: "es", edition: 1, durationSeconds: 6_150 }] }],
      });
      expect(JSON.stringify(matching)).not.toContain("/cut");
      expect(catalog.query({ primaryLanguage: "*" }).total).toBe(1);
      sources[0] = source("/replacement", "eng");
      await catalog.refresh();
      expect(catalog.query(filters).total).toBe(1);
      expect(catalog.query(filters, libraryScope(embyConnection().source, [])).total).toBe(0);
    } finally {
      catalog.close();
    }
  });

  it("reports missing only when every edition matching the selected primary language is missing", async () => {
    const sources = ["en-GB", "en-US", "fra", "deu"].map(Language => ({
      Path: "/" + Language,
      MediaStreams: [{ Index: 1, Type: "Audio" as const, Language }],
    }));
    let recovered = false;
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () => [{ Id: "mixed", Name: "Mixed outcomes", Type: "Movie", MediaSources: sources }],
      resolveCompanion: async file => {
        if (file === "/en-US" && !recovered) throw new Error("Unavailable");
        const available = file === "/fra";
        return {
          available,
          outcome: available ? "ready" : file === "/deu" ? "review" : "missing",
          path: null,
          reason: null,
          streamIndex: null,
          streamTitle: null,
          streams: available ? [{ index: 1, label: "Audio", language: "spa", audioDescription: false }] : [],
        };
      },
    });
    const missing = (primaryLanguage: string) => ({ primaryLanguage, companion: "missing" });
    try {
      await catalog.refresh();
      expect(catalog.query(missing("en-GB"))).toMatchObject({
        total: 1,
        mediaTypeCounts: { movies: 1, episodes: 0 },
        items: [{ companionStatus: "missing", companionTracks: [] }],
      });
      for (const [primaryLanguage, companionStatus] of [
        ["en-US", "error"],
        ["en", "error"],
        ["fr", "ready"],
        ["de", "review"],
        ["*", "ready"],
      ] as const) {
        expect(catalog.query({ primaryLanguage }).items[0]?.companionStatus).toBe(companionStatus);
        expect(catalog.query(missing(primaryLanguage))).toMatchObject({ total: 0, items: [] });
      }
      recovered = true;
      await catalog.refresh();
      expect(catalog.query(missing("en"))).toMatchObject({ total: 1, items: [{ companionStatus: "missing" }] });
      expect(catalog.query(missing("en"), libraryScope(embyConnection().source, [])).total).toBe(0);
      expect(catalog.query({ primaryLanguage: "fr", companion: "es" }).total).toBe(1);
    } finally {
      catalog.close();
    }
  });

  it("reopens an interrupted indexed catalog without restarting it or forgetting its last success", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-interrupted-scan-"));
    const filename = path.join(root, "library.sqlite");
    const loadItems = vi.fn(async () => []);
    const resolveCompanion = vi.fn();
    let catalog = new LibraryCatalog(filename, { loadItems, resolveCompanion });
    try {
      await catalog.refresh();
      const lastScanAt = catalog.scanStatus().lastScanAt;
      expect(lastScanAt).toBeTruthy();
      catalog.close();
      const db = new DatabaseSync(filename);
      try {
        db.exec("UPDATE library_meta SET value = 'true' WHERE key = 'scanning'");
      } finally {
        db.close();
      }
      catalog = new LibraryCatalog(filename, { loadItems, resolveCompanion });
      expect(catalog.scanStatus()).toMatchObject({
        scanning: false,
        availabilityStale: true,
        lastScanAt,
        lastFailureAt: expect.any(String),
      });
      expect(catalog.refreshDue(0)).toBe(false);
      expect(loadItems).toHaveBeenCalledTimes(1);
      const manualRetry = catalog.refresh(true);
      expect(catalog.isScanning()).toBe(true);
      expect(catalog.refresh()).toBe(manualRetry);
      await manualRetry;
      expect(loadItems).toHaveBeenCalledTimes(2);
      expect(catalog.scanStatus()).toMatchObject({ scanning: false, lastFailureAt: null });
    } finally {
      catalog.close();
      await rm(root, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === "win32")("repairs old catalog permissions and creates private WAL files", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-catalog-"));
    const filename = path.join(root, "library.sqlite");
    let catalog: LibraryCatalog | undefined;
    try {
      await chmod(root, 0o755);
      await writeFile(filename, "", { mode: 0o644 });
      catalog = new LibraryCatalog(filename);
      for (const suffix of ["", "-wal", "-shm"]) {
        expect((await stat(filename + suffix)).mode & 0o777).toBe(0o600);
      }
    } finally {
      catalog?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("invalidates cached counts after catalog removals, media changes, and companion rechecks", async () => {
    function item(id: string) {
      return {
        Id: id,
        Type: "Movie",
        Name: id,
        Path: `/media/${id}.mkv`,
        MediaSources: [{ MediaStreams: [{ Index: 1, Type: "Audio" as const, Language: "eng" }] }],
      };
    }
    let items = [item("keep"), item("remove")];
    let described = false;
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () => items,
      resolveCompanion: async mediaPath => {
        const available = described && mediaPath.endsWith("/add.mkv");
        return {
          available,
          outcome: available ? "ready" : "missing",
          reason: null,
          path: null,
          streamIndex: null,
          streamTitle: null,
          streams: available ? [{ index: 0, label: "AD", language: "eng", audioDescription: true }] : [],
        };
      },
    });
    const missing = { primaryLanguage: "en", companion: "missing" };
    const ad = { primaryLanguage: "en", trackType: "description" } as const;
    try {
      await catalog.refresh();
      expect(catalog.query(missing).total).toBe(2);
      expect(catalog.query(ad).total).toBe(0);
      items = [item("add")];
      await catalog.refresh();
      expect(catalog.query(missing)).toMatchObject({ total: 1, items: [{ id: "emby:add" }] });
      described = true;
      const store = new SetupStore();
      store.configuration.library.refreshIntervalMinutes = 60;
      const pool = new LibraryCatalogs(store, () => {
        throw new Error("Scheduled scan failed");
      });
      const wiring = vi.spyOn(pool, "current").mockReturnValue(catalog);
      const setup = vi.spyOn(config, "setupComplete", "get").mockReturnValue(true);
      const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
      try {
        await pool.refreshDue();
      } finally {
        now.mockRestore();
        setup.mockRestore();
        wiring.mockRestore();
      }
      expect(catalog.query(missing).total).toBe(0);
      expect(catalog.query(ad)).toMatchObject({ total: 1, items: [{ id: "emby:add" }] });
    } finally {
      catalog.close();
    }
  });

  it("returns bounded and deterministic pages from a 20,000-title catalog", async () => {
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () =>
        Array.from({ length: 20_000 }, (_, index) => ({
          Id: String(index).padStart(5, "0"),
          Type: index % 2 ? "Movie" : "Episode",
          Name: "Équal title",
          Path: `/library/${index}.mkv`,
          MediaSources: [{ MediaStreams: [{ Index: 1, Type: "Audio", Language: "eng" }] }],
        })),
      resolveCompanion: async () => ({
        available: false,
        outcome: "missing",
        reason: null,
        path: null,
        streamIndex: null,
        streamTitle: null,
        streams: [],
      }),
    });
    try {
      await catalog.refresh();
      const filters = { primaryLanguage: "en", search: "ÉQUAL", companion: "missing", limit: 1000 };
      const page = catalog.query({ ...filters, offset: 10_000 });
      expect(page.items).toHaveLength(250);
      expect(page.items[0]?.id).toBe("emby:10000");
      expect(page.mediaTypeCounts).toEqual({ movies: 10_000, episodes: 10_000 });
      expect(page.hasMore).toBe(true);
      expect(catalog.query({ ...filters, offset: 19_999 }).hasMore).toBe(false);
      const source = embyConnection().source;
      const allowed = Array.from({ length: 10_000 }, (_, index) => `emby:${String(2 * index + 1).padStart(5, "0")}`);
      const scope = libraryScope(source, allowed);
      const scopedPage = catalog.query({ ...filters, offset: 9_998 }, scope);
      expect(scopedPage.items.map(item => item.id)).toEqual(["emby:19997", "emby:19999"]);
      expect(scopedPage.mediaTypeCounts).toEqual({ movies: 10_000, episodes: 0 });
      expect(scopedPage.contentTypes).toEqual([{ value: "movie", label: "Movies" }]);
      expect(scopedPage.hasMore).toBe(false);
      expect(catalog.query(filters, libraryScope("different-source", allowed))).toMatchObject({
        items: [],
        total: 0,
        primaryLanguages: [],
        contentTypes: [],
      });
    } finally {
      catalog.close();
    }
  });

  it("normalizes common Emby language tags", () => {
    expect(languageKey("eng")).toBe("en");
    expect(languageKey("es-MX")).toBe("es-mx");
    expect(languageLabel("fra")).toMatch(/French/i);
    expect(languageKey("ukr")).toBe("uk");
    expect(languageKey("cym")).toBe("cy");
    expect(languageKey("zh_Hant_TW")).toBe("zh-hant-tw");
    expect(languageLabel("ice")).toMatch(/Icelandic/i);
  });

  it("counts only confirmed missing companion tracks, not unreadable, pending, or review results", async () => {
    const outcomes = ["missing", "error", "review", "scanning"] as const;
    let repaired = false;
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () => [
        ...outcomes.map(outcome => ({ Id: outcome, Path: "/" + outcome, Type: "Movie" })),
        { Id: "unreadable", Type: "Movie" },
      ],
      resolveCompanion: async name => {
        const outcome = outcomes.find(value => "/" + value === name);
        return {
          available: false,
          outcome: repaired && outcome === "error" ? "missing" : (outcome ?? "error"),
          path: null,
          reason: "Same text regardless of outcome.",
          streamIndex: null,
          streamTitle: null,
          streams: [],
        };
      },
    });
    try {
      await catalog.refresh();
      expect(catalog.query({ primaryLanguage: "*", companion: "missing", limit: 1 })).toMatchObject({
        total: 1,
        items: [{ id: "emby:missing", companionStatus: "missing" }],
      });
      const query = { primaryLanguage: "*", companion: "missing" };
      expect(catalog.query(query, libraryScope(embyConnection().source, ["emby:error"])).total).toBe(0);
      repaired = true;
      await catalog.refresh();
      expect(catalog.query(query).total).toBe(2);
    } finally {
      catalog.close();
    }
  });

  it("shows every title with the preferred Emby track and filters companion audio independently", async () => {
    const catalog = new LibraryCatalog(":memory:", {
      loadItems: async () => [
        {
          Id: "movie-ready",
          Type: "Movie",
          Name: "Ready movie",
          Path: "/media/ready.mkv",
          MediaSources: [
            { MediaStreams: [{ Index: 1, Type: "Audio", Language: "eng", DisplayTitle: "English EAC3 5.1" }] },
          ],
        },
        {
          Id: "movie-missing",
          Type: "Movie",
          Name: "Missing companion",
          Path: "/media/missing.mkv",
          MediaSources: [{ MediaStreams: [{ Index: 1, Type: "Audio", Language: "eng", DisplayTitle: "English AAC" }] }],
        },
        {
          Id: "movie-spanish-ad",
          Type: "Movie",
          Name: "Spanish described film",
          Path: "/media/described.mkv",
          MediaSources: [{ MediaStreams: [{ Index: 1, Type: "Audio", Language: "eng" }] }],
        },
        {
          Id: "episode-spanish",
          Type: "Episode",
          Name: "Episodio",
          SeriesName: "Prueba",
          ParentIndexNumber: 1,
          IndexNumber: 2,
          Path: "/media/spanish.mkv",
          MediaSources: [{ MediaStreams: [{ Index: 1, Type: "Audio", Language: "spa", DisplayTitle: "Español" }] }],
        },
        {
          Id: "movie-welsh",
          Type: "Movie",
          Name: "Welsh feature",
          Path: "/media/welsh.mkv",
          MediaSources: [{ MediaStreams: [{ Index: 1, Type: "Audio", Language: "cym" }] }],
        },
      ],
      resolveCompanion: async mediaPath => {
        const regularSpanish = { index: 1, label: "Spanish", language: "spa", audioDescription: false };
        const englishDescription = {
          index: 0,
          label: "English Audio Description",
          language: "eng",
          audioDescription: true,
        };
        const streams = mediaPath.includes("ready")
          ? [englishDescription, regularSpanish]
          : mediaPath.includes("described")
            ? [{ ...regularSpanish, label: "Spanish Audio Description", audioDescription: true }]
            : mediaPath.includes("spanish")
              ? [{ ...englishDescription, label: "English", audioDescription: false }]
              : [];
        if (mediaPath.includes("welsh"))
          streams.push({ ...englishDescription, language: "ice", label: "Icelandic Audio Description" });
        return {
          available: streams.length > 0,
          outcome: streams.length ? "ready" : "missing",
          reason: null,
          path: null,
          streamIndex: streams[0]?.index ?? null,
          streamTitle: streams[0]?.label ?? null,
          streams,
        };
      },
    });

    await catalog.refresh();

    const english = catalog.query({ primaryLanguage: "eng" });
    expect(english.contentTypes).toEqual([
      { value: "movie", label: "Movies" },
      { value: "series", label: "TV shows" },
    ]);
    expect(english.mediaTypeCounts).toEqual({ movies: 3, episodes: 0 });
    expect(english.items.map(item => item.id)).toEqual([
      "emby:movie-missing",
      "emby:movie-ready",
      "emby:movie-spanish-ad",
    ]);
    expect(english.items.find(item => item.id === "emby:movie-missing")?.companionStatus).toBe("missing");
    const described = catalog.query({ primaryLanguage: "en", trackType: "description" });
    expect(described.items.map(item => item.id)).toEqual(["emby:movie-ready", "emby:movie-spanish-ad"]);
    expect(described.mediaTypeCounts).toEqual({ movies: 2, episodes: 0 });
    expect(
      catalog.query({ primaryLanguage: "en", companion: "spa", trackType: "description" }).items.map(item => item.id),
    ).toEqual(["emby:movie-spanish-ad"]);
    expect(
      catalog.query({ primaryLanguage: "en", companion: "spa", trackType: "standard" }).items.map(item => item.id),
    ).toEqual(["emby:movie-ready"]);
    expect(catalog.query({ primaryLanguage: "en", companion: "missing" }).items.map(item => item.id)).toEqual([
      "emby:movie-missing",
    ]);
    expect(catalog.query({ primaryLanguage: "spa" }).items.map(item => item.id)).toEqual(["emby:episode-spanish"]);
    expect(catalog.query({ primaryLanguage: "spa", companion: "eng" }).items.map(item => item.id)).toEqual([
      "emby:episode-spanish",
    ]);
    expect(
      catalog.query({ primaryLanguage: "cy", companion: "isl", trackType: "description" }).items.map(item => item.id),
    ).toEqual(["emby:movie-welsh"]);
    expect(catalog.query({ primaryLanguage: "*" })).toMatchObject({
      primaryLanguage: "*",
      total: 5,
      mediaTypeCounts: { movies: 4, episodes: 1 },
    });
    expect(
      catalog.query({ primaryLanguage: "*", search: "Welsh", mediaType: "movie" }).items.map(item => item.id),
    ).toEqual(["emby:movie-welsh"]);
    catalog.close();
  });
});
