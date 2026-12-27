import { LibraryLimitError } from "./library-pages.js";
import { publishImport } from "./library-publication.js";
import { enrichCatalog } from "./library-enrichment.js";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { ALL_BROWSE_LANGUAGES, languageKey, type LibraryResponse } from "@hearalong/shared";
import { libraryItems, type EmbyItem } from "./emby.js";
import { resolveCompanionAudio } from "./media.js";
import { LibraryQueries, type LibraryFilters } from "./library-query.js";
import { embyConnection, type EmbyConnection } from "./emby-connection.js";
import { libraryScope, type LibraryScope } from "./library-scope.js";
import { openPrivateDatabase } from "./private-database.js";
import { CatalogQueryRunner } from "./library-query-runner.js";
import { rowToItem, type CatalogRow } from "./library-row.js";
import { availabilityRevision, initializeCatalog } from "./library-metadata.js";
import { config } from "./config.js";
import { stageLibraryItems } from "./library-import.js";

export { languageKey, languageLabel } from "@hearalong/shared";

interface LibraryDependencies {
  loadItems: (connection: EmbyConnection) => Promise<EmbyItem[]>;
  resolveCompanion: typeof resolveCompanionAudio;
}

const defaultDependencies: LibraryDependencies = { loadItems: libraryItems, resolveCompanion: resolveCompanionAudio };
const browseLanguageKey = (language: string) => (language === ALL_BROWSE_LANGUAGES ? language : languageKey(language));

export class LibraryCatalog {
  private readonly database: DatabaseSync;
  private readonly queries: LibraryQueries;
  private readonly reader: CatalogQueryRunner | undefined;
  private refreshPromise: Promise<void> | null = null;
  private forceRequested = false;
  private closing: Promise<void> | undefined;
  private retiring = false;

  constructor(
    databasePath = path.join(process.env.HEARALONG_CONFIG_DIR ?? "/config", "library.sqlite"),
    private readonly dependencies = defaultDependencies,
  ) {
    this.database = openPrivateDatabase(databasePath);
    this.reader =
      process.env.NODE_ENV === "production" && databasePath !== ":memory:"
        ? new CatalogQueryRunner(databasePath)
        : undefined;
    initializeCatalog(this.database);
    this.queries = new LibraryQueries(this.database);
  }

  refresh(force = false): Promise<void> {
    if (this.retiring) return Promise.resolve();
    this.forceRequested ||= force;
    this.refreshPromise ??= this.refreshCurrentSource().finally(() => {
      this.refreshPromise = null;
      this.forceRequested = false;
    });
    return this.refreshPromise;
  }

  private async refreshCurrentSource(): Promise<void> {
    for (let attempt = 0; attempt < 3 && !this.retiring; ++attempt) {
      const connection = embyConnection();
      const revision = availabilityRevision();
      let runtime = config.runtimeRevision;
      const changed = () => {
        if (runtime === config.runtimeRevision) return false;
        if (connection.source !== embyConnection().source || revision !== availabilityRevision()) return true;
        runtime = config.runtimeRevision;
        return false;
      };
      const full =
        this.forceRequested || !this.isFromSource(connection.source) || this.meta("availabilityRevision") !== revision;
      this.forceRequested = false;
      await this.performRefresh(connection, revision, full, changed);
      if (!changed() && (full || !this.forceRequested)) return;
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
      catalogRevision: this.meta("catalogRevision") ?? "initial",
      ...(authorized ? { scopeRevision: authorized.revision } : {}),
      items: rows.map(row => rowToItem(row, filters.primaryLanguage)),
      primaryLanguage: browseLanguageKey(filters.primaryLanguage),
      ...this.freshness(),
    };
  }

  async queryPage(filters: LibraryFilters, source: string, scope?: LibraryScope): Promise<LibraryResponse | null> {
    if (this.retiring) return null;
    if (!this.reader) return this.isFromSource(source) ? this.query(filters, scope) : null;
    const safeScope = scope ? { encodedIds: scope.encodedIds, revision: scope.revision } : undefined;
    const result = await this.reader.query(filters, source, safeScope);
    if (!result || this.retiring) return null;
    const { rows, ...page } = result;
    return {
      ...page,
      ...(scope ? { scopeRevision: scope.revision } : {}),
      items: (rows as CatalogRow[]).map(row => rowToItem(row, filters.primaryLanguage)),
      primaryLanguage: browseLanguageKey(filters.primaryLanguage),
      ...this.freshness(),
    };
  }

  isScanning(): boolean {
    return this.refreshPromise !== null;
  }

  private freshness(current = true) {
    const lastScanAt = current ? this.meta("lastScanAt") : null;
    return {
      scanning: this.isScanning(),
      lastScanAt,
      lastVerifiedAt: current ? this.meta("lastVerifiedAt") : null,
      availabilityStale: Boolean(lastScanAt && this.meta("availabilityRevision") !== availabilityRevision()),
    };
  }

  scanStatus() {
    // A replacement can fail before publishing its first import. Its failure
    // belongs to the attempted connection, not to the last successful catalog.
    const source = embyConnection().source;
    const failedSource = this.meta("lastFailureSource");
    const current = this.isFromSource(source);
    const relevant = failedSource ? failedSource === source : current;
    const limit = relevant ? this.meta("lastFailureLimit") : null;
    return {
      ...this.freshness(current),
      lastFailureAt: relevant ? this.meta("lastFailureAt") : null,
      ...(limit === "items" || limit === "bytes" ? { failureLimit: limit } : {}),
    };
  }

  shutdown(): Promise<void> {
    this.retiring = true;
    return (this.closing ??= this.closeWhenIdle());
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
    return (
      !lastScanAt ||
      this.meta("availabilityRevision") !== availabilityRevision() ||
      Date.now() - Date.parse(lastScanAt) >= intervalMinutes * 60_000
    );
  }

  private meta(key: string): string | null {
    const row = this.database.prepare("SELECT value FROM library_meta WHERE key = ?").get(key) as
      { value?: string } | undefined;
    return row?.value ?? null;
  }

  private setMeta(key: string, value: string): void {
    this.database
      .prepare("INSERT INTO library_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
      .run(key, value);
  }

  private async performRefresh(
    connection: EmbyConnection,
    revision: string,
    full: boolean,
    changed: () => boolean,
  ): Promise<void> {
    this.database
      .prepare("INSERT OR REPLACE INTO library_meta VALUES ('scanning', 'true'), ('scanningSource', ?)")
      .run(connection.source);
    try {
      const imported = await this.dependencies.loadItems(connection);
      const stop = () => this.retiring || changed();
      if (stop()) return;
      await stageLibraryItems(this.database, imported, connection.provider, stop);
      if (stop()) return;
      if (publishImport(this.database, connection.source)) this.queries.invalidateFacets();
      this.setMeta("lastScanAt", new Date().toISOString());
      const enrichmentIds = full
        ? null
        : new Set(
            this.database
              .prepare(
                `
        SELECT id FROM library_items WHERE companion_status IN ('scanning','error')
          OR instr(edition_statuses, '"error"') > 0 OR instr(edition_statuses, '"scanning"') > 0
      `,
              )
              .all()
              .map(row => row.id),
          );
      const items = enrichmentIds
        ? imported.filter(item => enrichmentIds.has(`${connection.provider}:${item.Id}`))
        : imported;
      await enrichCatalog(this.database, items, connection.provider, stop, {
        resolve: this.dependencies.resolveCompanion,
        invalidate: () => this.queries.invalidateFacets(),
      });
      if (stop()) return;
      if (full) this.setMeta("lastVerifiedAt", new Date().toISOString());
      this.setMeta("availabilityRevision", revision);
      this.database.exec(
        "DELETE FROM library_meta WHERE key IN ('lastFailureAt', 'lastFailureSource', 'lastFailureLimit')",
      );
    } catch (error) {
      this.database
        .prepare(
          "INSERT OR REPLACE INTO library_meta VALUES ('lastFailureAt', ?), ('lastFailureSource', ?), ('lastFailureLimit', ?)",
        )
        .run(new Date().toISOString(), connection.source, error instanceof LibraryLimitError ? error.limit : "");
      throw error;
    } finally {
      this.database.exec("DELETE FROM library_stage");
      this.setMeta("scanning", "false");
    }
  }
}

export function configuredPrimaryLanguage(preferences: { primaryLanguage: string }): string {
  return languageKey(preferences.primaryLanguage || "eng");
}
