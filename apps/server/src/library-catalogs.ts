import path from "node:path";
import { readdir, rm } from "node:fs/promises";
import { config } from "./config.js";
import { LibraryCatalog } from "./library.js";
import {
  mediaServerKey,
  resolveMediaServer,
  validMediaServerKey,
  withMediaServer,
  withoutMediaServer,
} from "./media-server-scope.js";
import type { SetupStore } from "./setup/store.js";

export class LibraryCatalogs {
  private readonly catalogs = new Map<string, LibraryCatalog>();
  private unconfigured: LibraryCatalog | undefined;
  private sweep: Promise<void> | undefined;
  private resweep = false;
  constructor(
    private readonly store: SetupStore,
    private readonly onError: () => void,
  ) {}

  current(): LibraryCatalog {
    const id = mediaServerKey() ?? "default";
    if (id === "default" && !this.store.configuration.emby.url)
      return (this.unconfigured ??= new LibraryCatalog(":memory:"));
    if (id !== "default" && !resolveMediaServer(this.store, id)) throw new Error("The media server is disconnected.");
    let catalog = this.catalogs.get(id);
    if (!catalog) {
      catalog = new LibraryCatalog(this.filename(id));
      this.catalogs.set(id, catalog);
    }
    return catalog;
  }

  private filename(id: string) {
    if (id !== "default" && !validMediaServerKey(id)) throw new Error("Invalid media server catalog ID.");
    return path.join(this.store.root, id === "default" ? "library.sqlite" : `library-${id}.sqlite`);
  }

  private configured(id: string) {
    return id === "default"
      ? Boolean(this.store.configuration.emby.url)
      : this.store.configuration.mediaServers?.some(server => server.id === id);
  }

  async retire(id: string): Promise<void> {
    const filename = this.filename(id);
    if (this.configured(id)) throw new Error("Cannot retire an active media server catalog.");
    await this.catalogs.get(id)?.shutdown();
    this.catalogs.delete(id);
    // These are rebuildable app-owned catalog files, not media or account data.
    for (const suffix of ["", "-wal", "-shm", "-journal"]) await rm(filename + suffix, { force: true });
  }

  async pruneOrphaned(): Promise<void> {
    const ids = new Set<string>();
    for (const name of await readdir(this.store.root)) {
      const id = /^library-([a-f0-9-]+)\.sqlite(?:-(?:wal|shm|journal))?$/.exec(name)?.[1];
      if (id && validMediaServerKey(id)) ids.add(id);
    }
    for (const id of ids) {
      if (!this.configured(id) && !this.store.configuration.pendingMediaServerRemovals?.some(row => row.id === id)) {
        await this.retire(id);
      }
    }
  }

  refreshCurrent(): void {
    if (config.setupComplete) void this.current().refresh(true).catch(this.onError);
  }

  refreshDue(sourcesChanged = false): Promise<void> {
    if (this.sweep) {
      this.resweep ||= sourcesChanged;
      return this.sweep;
    }
    return (this.sweep = this.refreshChanged()
      .catch(this.onError)
      .finally(() => {
        this.sweep = undefined;
      }));
  }

  private async refreshChanged(): Promise<void> {
    // A save can arrive while we're checking a later server. Revisit the
    // earlier catalogs once; the normal timer handles any further changes.
    this.resweep = false;
    await this.refreshAll();
    if (this.resweep) await this.refreshAll();
  }

  private async refreshAll(): Promise<void> {
    const run = async () => {
      if (!config.setupComplete) return;
      const catalog = this.current();
      if (catalog.refreshDue(this.store.configuration.library.refreshIntervalMinutes))
        await catalog.refresh(true).catch(this.onError);
    };
    await withoutMediaServer(run);
    for (const server of this.store.configuration.mediaServers ?? []) {
      if (resolveMediaServer(this.store, server.id)) await withMediaServer(this.store, server.id, run);
    }
  }

  async shutdown(): Promise<void> {
    await this.sweep;
    await Promise.all([
      this.unconfigured?.shutdown(),
      ...[...this.catalogs.values()].map(catalog => catalog.shutdown()),
    ]);
  }
}
