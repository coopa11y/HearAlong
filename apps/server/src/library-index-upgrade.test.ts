import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { initializeCatalog } from "./library-metadata.js";
import { LibraryQueries } from "./library-query.js";

// The previous release used a five-column, edition-unaware derived table.
function previousCatalog(db: DatabaseSync) {
  const populate = (column: string, side: string) =>
    `INSERT OR IGNORE INTO library_track_lookup
      SELECT NEW.id,'${side}',catalog_language_key(json_extract(value,'$.language')),
        catalog_language_base(json_extract(value,'$.language')),COALESCE(json_extract(value,'$.audioDescription'),0)
        FROM json_each(NEW.${column});`;
  const insert = populate("primary_tracks", "p") + populate("companion_tracks", "c");
  db.exec(`
    CREATE TABLE library_items (id TEXT PRIMARY KEY,media_type TEXT,title TEXT,series_name TEXT,series_id TEXT,
      season_number INTEGER,episode_number INTEGER,media_path TEXT,primary_tracks TEXT,companion_tracks TEXT,
      companion_status TEXT,updated_at TEXT);
    CREATE TABLE library_track_revision (id INTEGER PRIMARY KEY CHECK(id=1),revision TEXT NOT NULL);
    INSERT INTO library_track_revision VALUES(1,'previous');
    CREATE TABLE library_track_lookup (item_id TEXT NOT NULL,side TEXT NOT NULL,lang_key TEXT NOT NULL,
      lang_base TEXT NOT NULL,described INTEGER NOT NULL,PRIMARY KEY(item_id,side,lang_key,described)) WITHOUT ROWID;
    CREATE INDEX library_track_by_base ON library_track_lookup(item_id,side,lang_base,described);
    CREATE TRIGGER library_track_insert AFTER INSERT ON library_items BEGIN ${insert} END;
    CREATE TRIGGER library_track_update AFTER UPDATE OF primary_tracks,companion_tracks ON library_items
      WHEN OLD.primary_tracks IS NOT NEW.primary_tracks OR OLD.companion_tracks IS NOT NEW.companion_tracks BEGIN
      DELETE FROM library_track_lookup WHERE item_id=NEW.id; ${insert} END;
    CREATE TRIGGER library_track_delete AFTER DELETE ON library_items BEGIN
      DELETE FROM library_track_lookup WHERE item_id=OLD.id; END;
  `);
  new LibraryQueries(db, true);
  db.exec(`INSERT INTO library_items(id,media_type,title,primary_tracks,companion_tracks,companion_status)
    VALUES('1','movie','Fixture','[{"language":"en"}]','[{"language":"es"}]','ready')`);
}

it("upgrades the previous index twice and restores its original triggers from an offline copy", () => {
  const dir = mkdtempSync(join(tmpdir(), "catalog-upgrade-"));
  const file = join(dir, "catalog.sqlite");
  const backup = join(dir, "previous.sqlite");
  const filters = { primaryLanguage: "en", companion: "es" };
  try {
    {
      using db = new DatabaseSync(file);
      previousCatalog(db);
      expect(db.prepare("SELECT * FROM library_track_lookup").all()).toHaveLength(2);
    }
    copyFileSync(file, backup);
    for (let start = 0; start < 2; start++) {
      using db = new DatabaseSync(file);
      initializeCatalog(db);
      const queries = new LibraryQueries(db);
      expect(queries.page(filters).total).toBe(1);
      expect(queries.page(filters, { revision: "none", encodedIds: "[]" }).total).toBe(0);
      expect(db.prepare("SELECT edition FROM library_track_lookup").all()).toEqual([{ edition: 0 }, { edition: 0 }]);
      db.exec(`UPDATE library_items SET companion_tracks='[{"language":"es","edition":2}]'`);
      expect(new LibraryQueries(db).page(filters).total).toBe(0);
      db.exec(`UPDATE library_items SET companion_tracks='[{"language":"es"}]'`);
    }
    copyFileSync(backup, join(dir, "restored.sqlite"));
    using restored = new DatabaseSync(join(dir, "restored.sqlite"));
    new LibraryQueries(restored, true);
    restored.exec(`UPDATE library_items SET companion_tracks='[{"language":"fr"}]'`);
    expect(restored.prepare("PRAGMA table_info(library_track_lookup)").all()).toHaveLength(5);
    expect(restored.prepare("SELECT lang_key FROM library_track_lookup WHERE side='c'").get()?.lang_key).toBe("fr");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
