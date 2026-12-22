import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { advanceMediaServerRevision, config } from "./config.js";
import { embyConnection } from "./emby-connection.js";
import { LibraryCatalogs } from "./library-catalogs.js";
import { libraryScope } from "./library-scope.js";
import { LibraryCatalog } from "./library.js";
import { mediaServerKey, withMediaServer } from "./media-server-scope.js";
import { SetupStore } from "./setup/store.js";

const filters = { primaryLanguage: "*" };
const mapping = (containerPath: string) => ({ embyPath: "/media", containerPath, readable: true });
const items = [{ Id: "42", Type: "Movie", Name: "Fixture", Path: "/media/film.mkv" }];
const result = (available: boolean) => ({
  available,
  outcome: available ? ("ready" as const) : ("missing" as const),
  reason: null,
  path: null,
  streamIndex: null,
  streamTitle: null,
  streams: available ? [{ index: 1, language: "spa", label: "Spanish", audioDescription: false }] : [],
});

afterEach(() => {
  vi.restoreAllMocks();
  new SetupStore().applyRuntime();
});

it("rechecks only affected catalogs, including global source changes from a scoped request, and respects manual mode", async () => {
  const store = new SetupStore();
  const id = randomUUID();
  store.configuration.setup.completed = true;
  store.configuration.mediaPaths = [mapping("/old")];
  store.configuration.mediaServers = [
    {
      provider: "jellyfin",
      url: "https://media.fixture",
      serverId: "extra",
      id,
      serverName: "Extra",
      access: { ...store.configuration.access, userId: "1" },
      mediaPaths: [mapping("/more")],
    },
  ];
  store.secrets.mediaServerKeys = { [id]: "key" };
  store.applyRuntime();
  const resolve = vi.fn(async () => result(config.mediaPathMappings[0]?.containerPath === "/new"));
  const extraResolve = vi.fn(async () => result(config.companionAudioSources.separate));
  const primary = new LibraryCatalog(":memory:", { loadItems: async () => items, resolveCompanion: resolve });
  const extra = new LibraryCatalog(":memory:", { loadItems: async () => items, resolveCompanion: extraResolve });
  const onError = vi.fn();
  const pool = new LibraryCatalogs(store, onError);
  vi.spyOn(pool, "current").mockImplementation(() => (mediaServerKey() ? extra : primary));
  const scoped = <T>(fn: () => T) => withMediaServer(store, id, fn);
  try {
    await pool.refreshDue();
    expect(primary.query(filters)).toMatchObject({ availabilityStale: false, items: [{ companionStatus: "missing" }] });
    store.configuration.mediaPaths = [mapping("/new")];
    store.applyRuntime();
    await pool.refreshDue(true);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(extraResolve).toHaveBeenCalledTimes(1);
    expect(primary.query(filters).items[0]?.companionStatus).toBe("ready");
    expect(primary.query(filters, libraryScope(embyConnection().source, [])).items).toEqual([]);

    store.configuration.mediaServers[0]!.mediaPaths = [mapping("/other")];
    advanceMediaServerRevision(id);
    await scoped(() => pool.refreshDue(true));
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(extraResolve).toHaveBeenCalledTimes(2);
    store.configuration.library.refreshIntervalMinutes = 0;
    store.configuration.companionAudio.source = "separate-library";
    store.applyRuntime();
    await scoped(() => pool.refreshDue(true));
    expect(primary.scanStatus()).toMatchObject({ availabilityStale: true, lastVerifiedAt: expect.any(String) });
    expect(scoped(() => extra.query(filters))).toMatchObject({
      availabilityStale: true,
      items: [{ companionStatus: "missing" }],
    });
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(extraResolve).toHaveBeenCalledTimes(2);
    await scoped(() => extra.refresh(true));
    expect(scoped(() => extra.query(filters))).toMatchObject({
      availabilityStale: false,
      items: [{ companionStatus: "ready" }],
    });
    expect(primary.scanStatus().availabilityStale).toBe(true);
    store.configuration.library.refreshIntervalMinutes = 60;
    await pool.refreshDue();
    expect(resolve).toHaveBeenCalledTimes(3);
    store.configuration.companionAudio.pathMappings = [{ normalPath: "/new", companionPath: "/audio", readable: true }];
    store.applyRuntime();
    await scoped(() => pool.refreshDue(true));
    expect(resolve).toHaveBeenCalledTimes(4);
    expect(extraResolve).toHaveBeenCalledTimes(3);
    store.configuration.companionAudio.pathMappings.push({
      normalPath: "/other/TV",
      companionPath: "/shows",
      readable: true,
    });
    store.applyRuntime();
    await pool.refreshDue(true);
    expect(resolve).toHaveBeenCalledTimes(4);
    expect(extraResolve).toHaveBeenCalledTimes(4);
    expect(onError).not.toHaveBeenCalled();
  } finally {
    primary.close();
    extra.close();
  }
});

it("never publishes a superseded probe as verified when policy changes during enrichment", async () => {
  const store = new SetupStore();
  store.applyRuntime();
  const resolve = vi.fn(async () => {
    const before = config.preparationMinimumConfidence;
    if (before === 0.9) {
      store.configuration.companionAudio.minimumConfidence = 0.99;
      store.applyRuntime();
    }
    return result(before === 0.9);
  });
  const catalog = new LibraryCatalog(":memory:", { loadItems: async () => items, resolveCompanion: resolve });
  try {
    await catalog.refresh();
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(catalog.query(filters)).toMatchObject({
      availabilityStale: false,
      lastVerifiedAt: expect.any(String),
      items: [{ companionStatus: "missing" }],
    });
  } finally {
    catalog.close();
  }
});

it.each(["failed", "interrupted"])(
  "attributes a replacement server's first %s scan separately from the old catalog",
  async outcome => {
    const root = await mkdtemp(join(tmpdir(), "hearalong-replaced-catalog-"));
    const file = join(root, "library.sqlite");
    const store = new SetupStore(root);
    const select = (serverId: string) => {
      store.configuration.emby = { url: "https://same.fixture", serverName: serverId, serverId };
      store.applyRuntime();
    };
    const loadItems = vi.fn(async () => items);
    const deps = { loadItems, resolveCompanion: async () => result(true) };
    let catalog = new LibraryCatalog(file, deps);
    try {
      select("A");
      await catalog.refresh(true);
      loadItems.mockRejectedValueOnce(new Error("Offline"));
      await expect(catalog.refresh(true)).rejects.toThrow("Offline");
      expect(catalog.scanStatus()).toMatchObject({
        lastScanAt: expect.any(String),
        lastVerifiedAt: expect.any(String),
        lastFailureAt: expect.any(String),
      });
      select("B");
      expect(catalog.scanStatus()).toMatchObject({ lastScanAt: null, lastVerifiedAt: null, lastFailureAt: null });
      if (outcome === "failed") {
        loadItems.mockRejectedValueOnce(new Error("Unreachable"));
        await expect(catalog.refresh(true)).rejects.toThrow("Unreachable");
      } else {
        const db = new DatabaseSync(file);
        try {
          db.prepare("INSERT OR REPLACE INTO library_meta VALUES ('scanning', 'true'), ('scanningSource', ?)").run(
            embyConnection().source,
          );
        } finally {
          db.close();
        }
      }
      catalog.close();
      catalog = new LibraryCatalog(file, deps);
      expect(catalog.scanStatus()).toMatchObject({
        lastScanAt: null,
        lastVerifiedAt: null,
        lastFailureAt: expect.any(String),
      });
      select("A");
      expect(catalog.scanStatus().lastFailureAt).toBeNull();
      select("B");
      await catalog.refresh(true);
      expect(catalog.scanStatus()).toMatchObject({
        lastScanAt: expect.any(String),
        lastVerifiedAt: expect.any(String),
        lastFailureAt: null,
        availabilityStale: false,
      });
    } finally {
      catalog.close();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it("fully verifies same-path companion audio on overdue startup, but not on a metadata-only scan", async () => {
  const root = await mkdtemp(join(tmpdir(), "hearalong-freshness-"));
  const file = join(root, "library.sqlite");
  const store = new SetupStore(root);
  store.configuration.setup.completed = true;
  store.configuration.library.refreshIntervalMinutes = 60;
  store.applyRuntime();
  let available = false;
  const resolveCompanion = vi.fn(async () => result(available));
  const deps = { loadItems: async () => items, resolveCompanion };
  let catalog = new LibraryCatalog(file, deps);
  try {
    await catalog.refresh();
    const verified = catalog.scanStatus().lastVerifiedAt;
    available = true;
    await catalog.refresh();
    expect(catalog.scanStatus().lastVerifiedAt).toBe(verified);
    expect(resolveCompanion).toHaveBeenCalledTimes(1);
    catalog.close();
    catalog = new LibraryCatalog(file, deps);
    const pool = new LibraryCatalogs(store, () => {
      throw new Error("Startup scan failed.");
    });
    vi.spyOn(pool, "current").mockReturnValue(catalog);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 61 * 60_000);
    await pool.refreshDue();
    expect(resolveCompanion).toHaveBeenCalledTimes(2);
    expect(catalog.query(filters).items[0]?.companionStatus).toBe("ready");
  } finally {
    catalog.close();
    await rm(root, { recursive: true, force: true });
  }
});
