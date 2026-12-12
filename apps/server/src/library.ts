import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type {
  CompanionStatus,
  LibraryResponse,
  MediaProvider,
} from "@hearalong/shared";
import { libraryItems, type EmbyItem } from "./emby.js";
import { resolveCompanionAudio } from "./media.js";
import { LibraryQueries, type LibraryFilters } from "./library-query.js";
import { embyConnection, type EmbyConnection } from "./emby-connection.js";
import { libraryScope, type LibraryScope } from "./library-scope.js";
import { openPrivateDatabase } from "./private-database.js";
import { CatalogQueryRunner } from "./library-query-runner.js";
import { rowToItem, type CatalogRow } from "./library-row.js";
import { reconcileInterruptedScan } from "./library-metadata.js";
import { stageLibraryItems, tracks } from "./library-import.js";

import { ALL_BROWSE_LANGUAGES, languageKey } from "@hearalong/shared";
export { languageKey, languageLabel } from "@hearalong/shared";


interface LibraryDependencies {
  loadItems: (connection: EmbyConnection) => Promise<EmbyItem[]>;
  resolveCompanion: typeof resolveCompanionAudio;
}

const defaultDependencies: LibraryDependencies = { loadItems: libraryItems, resolveCompanion: resolveCompanionAudio };
const browseLanguageKey = (language: string) => language === ALL_BROWSE_LANGUAGES ? language : languageKey(language);


export class LibraryCatalog {
  private readonly database: DatabaseSync;
  private readonly queries: LibraryQueries;
  private readonly reader: CatalogQueryRunner | undefined;
  private refreshPromise: Promise<void> | null = null;
  private forceRequested = false;
  private closing: Promise<void> | undefined;
  private retiring = false;

  constructor(databasePath = path.join(process.env.HEARALONG_CONFIG_DIR ?? "/config", "library.sqlite"), private readonly dependencies = defaultDependencies) {
    this.database = openPrivateDatabase(databasePath);
    this.reader = process.env.NODE_ENV === "production" && databasePath !== ":memory:" ? new CatalogQueryRunner(databasePath) : undefined;
    this.database.exec(`
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      PRAGMA temp_store=MEMORY;
      CREATE TABLE IF NOT EXISTS library_items (
        id TEXT PRIMARY KEY,
        media_type TEXT NOT NULL CHECK(media_type IN ('movie','episode')),
        title TEXT NOT NULL,
        series_name TEXT,
        series_id TEXT,
        season_number INTEGER,
        episode_number INTEGER,
        media_path TEXT,
        primary_tracks TEXT NOT NULL,
        companion_tracks TEXT NOT NULL DEFAULT '[]',
        companion_status TEXT NOT NULL DEFAULT 'scanning',
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS library_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TEMP TABLE library_stage (
        id TEXT PRIMARY KEY, media_type TEXT, title TEXT, series_name TEXT, series_id TEXT,
        season_number INTEGER, episode_number INTEGER, media_path TEXT, primary_tracks TEXT
      );
    `);
    if (!this.database.prepare("PRAGMA table_info(library_items)").all().some(row => row.name === "series_id")) {
      this.database.exec("ALTER TABLE library_items ADD COLUMN series_id TEXT; DELETE FROM library_meta WHERE key = 'lastScanAt';");
    }
    if (this.meta("companion-classification") !== "1") {
      this.database.exec(`BEGIN IMMEDIATE;
        UPDATE library_items SET companion_status='scanning' WHERE companion_status NOT IN ('ready','scanning');
        DELETE FROM library_meta WHERE key='lastScanAt' AND EXISTS (SELECT 1 FROM library_items WHERE companion_status='scanning');
        INSERT OR REPLACE INTO library_meta(key,value) VALUES ('companion-classification','1');
        COMMIT;`);
    }
    // The previous process's staging table and in-memory job no longer exist.
    reconcileInterruptedScan(this.database);
    this.queries = new LibraryQueries(this.database);
  }

  refresh(force = false): Promise<void> {
    if (this.retiring) return Promise.resolve();
    this.forceRequested ||= force;
    this.refreshPromise ??= this.refreshCurrentSource().finally(() => { this.refreshPromise = null; this.forceRequested = false; });
    return this.refreshPromise;
  }

  private async refreshCurrentSource(): Promise<void> {
    for (let attempt = 0; attempt < 3 && !this.retiring; ++attempt) {
      const previous = embyConnection().source;
      await this.performRefresh();
      if (previous === embyConnection().source) return;
    }
  }

  isFromSource(source: string): boolean {
    return this.meta("authorizationSource") === source;
  }

  query(filters: LibraryFilters, scope?: LibraryScope): LibraryResponse {
    const authorized = scope && !this.isFromSource(scope.source) ? libraryScope(scope.source, []) : scope;
    const { rows, ...page } = this.queries.page<CatalogRow>(filters, authorized);
    return {
      ...page,
      ...(authorized ? { scopeRevision: authorized.revision } : {}),
      items: rows.map(rowToItem),
      primaryLanguage: browseLanguageKey(filters.primaryLanguage),
      scanning: this.isScanning(),
      lastScanAt: this.meta("lastScanAt"),
    };
  }

  async queryPage(filters: LibraryFilters, source: string, scope?: LibraryScope): Promise<LibraryResponse | null> {
    if (this.retiring) return null;
    if (!this.reader) return this.isFromSource(source) ? this.query(filters, scope) : null;
    const safeScope = scope ? { encodedIds: scope.encodedIds, revision: scope.revision } : undefined;
    const result = await this.reader.query(filters, source, safeScope);
    if (!result || this.retiring) return null;
    const { rows, ...page } = result;
    return { ...page, ...(scope ? { scopeRevision: scope.revision } : {}),
      items: (rows as CatalogRow[]).map(rowToItem), primaryLanguage: browseLanguageKey(filters.primaryLanguage),
      scanning: this.isScanning(), lastScanAt: this.meta("lastScanAt") };
  }

  isScanning(): boolean { return this.refreshPromise !== null; }

  scanStatus() {
    return { scanning: this.isScanning(), lastScanAt: this.meta("lastScanAt"), lastFailureAt: this.meta("lastFailureAt") };
  }

  shutdown(): Promise<void> {
    this.retiring = true;
    return this.closing ??= this.closeWhenIdle();
  }

  private async closeWhenIdle(): Promise<void> {
    await this.reader?.close();
    await this.refreshPromise?.catch(() => undefined);
    this.close();
  }

  close(): void {
    this.database.close();
  }

  refreshDue(intervalMinutes: number): boolean {
    if (!this.refreshPromise && !this.isFromSource(embyConnection().source)) return true;
    if (intervalMinutes <= 0 || this.refreshPromise) return false;
    const lastScanAt = this.meta("lastScanAt");
    return !lastScanAt || Date.now() - Date.parse(lastScanAt) >= intervalMinutes * 60_000;
  }

  private meta(key: string): string | null {
    const row = this.database.prepare("SELECT value FROM library_meta WHERE key = ?").get(key) as { value?: string } | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.database.prepare("INSERT INTO library_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, value);
  }

  private async performRefresh(): Promise<void> {
    this.setMeta("scanning", "true");
    const connection = embyConnection();
    try {
      const imported = await this.dependencies.loadItems(connection);
      if (this.retiring) return;
      await stageLibraryItems(this.database, imported, connection.provider, () => this.retiring);
      if (this.retiring || connection.source !== embyConnection().source) return;
      this.publishImport(connection.source);
      const enrichmentIds = this.forceRequested ? null : new Set((this.database.prepare("SELECT id FROM library_items WHERE companion_status IN ('scanning','error')").all() as unknown as Array<{ id: string }>).map((row) => row.id));
      await this.enrich(enrichmentIds ? imported.filter((item) => enrichmentIds.has(`${connection.provider}:${item.Id}`)) : imported, connection.provider);
      this.setMeta("lastScanAt", new Date().toISOString());
      this.database.exec("DELETE FROM library_meta WHERE key = 'lastFailureAt'");
    } catch (error) {
      this.setMeta("lastFailureAt", new Date().toISOString());
      throw error;
    } finally {
      this.database.exec("DELETE FROM library_stage");
      this.setMeta("scanning", "false");
    }
  }

  private publishImport(source: string): void {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const sourceChanged = !this.isFromSource(source);
      if (sourceChanged) this.database.exec("DELETE FROM library_items");
      const changed = this.database.prepare(`
        INSERT INTO library_items(id,media_type,title,series_name,series_id,season_number,episode_number,media_path,primary_tracks,updated_at)
        SELECT id,media_type,title,series_name,series_id,season_number,episode_number,media_path,primary_tracks,?
        FROM library_stage WHERE true
        ON CONFLICT(id) DO UPDATE SET media_type=excluded.media_type,title=excluded.title,series_name=excluded.series_name,series_id=excluded.series_id,
          season_number=excluded.season_number,episode_number=excluded.episode_number,media_path=excluded.media_path,
          primary_tracks=excluded.primary_tracks,
          companion_status=CASE WHEN library_items.media_path IS excluded.media_path THEN library_items.companion_status ELSE 'scanning' END,
          companion_tracks=CASE WHEN library_items.media_path IS excluded.media_path THEN library_items.companion_tracks ELSE '[]' END,
          updated_at=excluded.updated_at
        WHERE (library_items.media_type,library_items.title,library_items.series_name,library_items.series_id,library_items.season_number,
               library_items.episode_number,library_items.media_path,library_items.primary_tracks)
          IS NOT (excluded.media_type,excluded.title,excluded.series_name,excluded.series_id,excluded.season_number,
                  excluded.episode_number,excluded.media_path,excluded.primary_tracks)
      `).run(new Date().toISOString()).changes;
      const removed = this.database.prepare("DELETE FROM library_items WHERE id NOT IN (SELECT id FROM library_stage)").run().changes;
      this.setMeta("authorizationSource", source);
      this.database.exec("COMMIT");
      if (sourceChanged || changed > 0 || removed > 0) this.queries.invalidateFacets();
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  private async enrich(items: EmbyItem[], provider: MediaProvider): Promise<void> {
    const update = this.database.prepare(`
      UPDATE library_items SET companion_tracks=?, companion_status=? WHERE id=?
        AND (companion_tracks IS NOT ? OR companion_status IS NOT ?)
    `);
    const pending: Array<[string, CompanionStatus, string]> = [];
    let lastFlush = Date.now();
    const flush = () => {
      if (!pending.length) return;
      let changed = false;
      this.database.exec("BEGIN IMMEDIATE");
      try {
        for (const [tracks, status, id] of pending) {
          if (update.run(tracks, status, id, tracks, status).changes > 0) changed = true;
        }
        this.database.exec("COMMIT");
      } catch (error) {
        this.database.exec("ROLLBACK");
        throw error;
      }
      pending.length = 0;
      lastFlush = Date.now();
      if (changed) this.queries.invalidateFacets();
    };
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length && !this.retiring) {
        const item = items[cursor++];
        if (!item) return;
        let details = "[]";
        let status: CompanionStatus = "error";
        if (item.Path) {
          try {
            const companion = await this.dependencies.resolveCompanion(item.Path);
            details = JSON.stringify(tracks(companion.streams));
            status = companion.available ? "ready" : companion.outcome ?? "error";
          } catch {
            status = "error";
          }
        }
        pending.push([details, status, `${provider}:${item.Id}`]);
        if (pending.length >= 128 || Date.now() - lastFlush >= 250) flush();
      }
    };
    await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
    flush();
  }
}

export function configuredPrimaryLanguage(preferences: { primaryLanguage: string }): string {
  return languageKey(preferences.primaryLanguage || "eng");
}
