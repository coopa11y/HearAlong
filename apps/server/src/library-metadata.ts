import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import path from "node:path";
import { config } from "./config.js";
import { mediaServerKey } from "./media-server-scope.js";

const root = (value: string) => path.posix.normalize(value).replace(/\/?$/, "/");

function activeCompanionMappings() {
  // Mirror resolveCompanionAudio: only the default connection may also use
  // provider paths for separate files. Ignore pairs outside this catalog.
  const roots = config.mediaPathMappings.flatMap(row => mediaServerKey()
    ? [root(row.containerPath)] : [root(row.containerPath), root(row.embyPath)]);
  return config.companionPathMappings.flatMap(row => {
    const normal = root(row.normalPath);
    return roots.some(folder => normal.startsWith(folder) || folder.startsWith(normal))
      ? [[normal, root(row.companionPath)]] : [];
  });
}

// This revision is separate from provider authorization. A changed path or
// policy invalidates companion availability, not profile visibility.
export function availabilityRevision(): string {
  const { embedded, prepared, separate } = config.companionAudioSources;
  return createHash("sha256").update(JSON.stringify([
    embedded,
    config.mediaPathMappings.map(row => [row.embyPath, row.containerPath, prepared && row.alignedAudioGroup]),
    prepared && [config.alignedAudioRoot, config.preparationMinimumConfidence],
    separate && [config.companionAudioSource, activeCompanionMappings()],
  ])).digest("hex");
}

export function initializeCatalog(db: DatabaseSync): void {
  db.exec(`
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
  if (!db.prepare("PRAGMA table_info(library_items)").all().some(row => row.name === "series_id")) {
    db.exec("ALTER TABLE library_items ADD COLUMN series_id TEXT; DELETE FROM library_meta WHERE key = 'lastScanAt';");
  }
  if (db.prepare("SELECT value FROM library_meta WHERE key='companion-classification'").get()?.value !== "1") {
    db.exec(`BEGIN IMMEDIATE;
      UPDATE library_items SET companion_status='scanning' WHERE companion_status NOT IN ('ready','scanning');
      DELETE FROM library_meta WHERE key='lastScanAt' AND EXISTS (SELECT 1 FROM library_items WHERE companion_status='scanning');
      INSERT OR REPLACE INTO library_meta(key,value) VALUES ('companion-classification','1');
      COMMIT;`);
  }
  // The previous process's staging table and in-memory job no longer exist.
  reconcileInterruptedScan(db);
}

function reconcileInterruptedScan(db: DatabaseSync): void {
  const marker = db.prepare("SELECT value FROM library_meta WHERE key = 'scanning'").get();
  if (marker?.value !== "true") return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT OR REPLACE INTO library_meta VALUES ('scanning', 'false'), ('lastFailureAt', ?)")
      .run(new Date().toISOString());
    db.exec("INSERT OR REPLACE INTO library_meta SELECT 'lastFailureSource', value FROM library_meta WHERE key='scanningSource'");
    db.exec("UPDATE library_items SET companion_status = 'error' WHERE companion_status = 'scanning'; DELETE FROM library_meta WHERE key='availabilityRevision'; COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
