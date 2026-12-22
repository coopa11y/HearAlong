import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import aliases from "@hearalong/shared/language-aliases.json" with { type: "json" };

// Bump the algorithm revision when languageKey or the indexed row projection
// changes. Alias-table and ICU updates invalidate membership automatically.
const revision = createHash("sha256")
  .update(JSON.stringify([2, process.versions.icu, aliases]))
  .digest("hex");
type Side = "p" | "c";

function populate(side: Side, trigger = false) {
  const column = side === "p" ? "primary_tracks" : "companion_tracks";
  const row = trigger ? "NEW" : "library_items";
  const json = `${row}.${column}`;
  return `INSERT OR IGNORE INTO library_track_lookup
    SELECT ${row}.id, '${side}', catalog_language_key(json_extract(track.value, '$.language')),
      catalog_language_base(json_extract(track.value, '$.language')),
      COALESCE(json_extract(track.value, '$.audioDescription'), 0), COALESCE(json_extract(track.value, '$.edition'), 0)
    FROM ${trigger ? "" : "library_items, "}json_each(CASE WHEN json_valid(${json}) THEN ${json} ELSE '[]' END) track
    WHERE track.type = 'object';`;
}

export function installTrackMembership(db: DatabaseSync) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const columns = db.prepare("PRAGMA table_info(library_track_lookup)").all();
    if (columns.length && !columns.some(column => column.name === "edition")) {
      // Only the derived index is replaced. The catalog stays available.
      db.exec("DROP TABLE library_track_lookup; DELETE FROM library_track_revision");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS library_track_revision (id INTEGER PRIMARY KEY CHECK(id=1), revision TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS library_track_lookup (
        item_id TEXT NOT NULL, side TEXT NOT NULL, lang_key TEXT NOT NULL, lang_base TEXT NOT NULL, described INTEGER NOT NULL,
        edition INTEGER NOT NULL, PRIMARY KEY(item_id, side, lang_key, described, edition)
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS library_track_by_base ON library_track_lookup(item_id, side, lang_base, described);
    `);
    if (db.prepare("SELECT revision FROM library_track_revision WHERE id=1").get()?.revision !== revision) {
      db.exec(`
        DROP TRIGGER IF EXISTS library_track_insert;
        DROP TRIGGER IF EXISTS library_track_update;
        DROP TRIGGER IF EXISTS library_track_delete;
        DELETE FROM library_track_lookup;
        ${populate("p")} ${populate("c")}
        CREATE TRIGGER library_track_insert AFTER INSERT ON library_items BEGIN ${populate("p", true)} ${populate("c", true)} END;
        CREATE TRIGGER library_track_update AFTER UPDATE OF primary_tracks, companion_tracks ON library_items
          WHEN OLD.primary_tracks IS NOT NEW.primary_tracks OR OLD.companion_tracks IS NOT NEW.companion_tracks BEGIN
          DELETE FROM library_track_lookup WHERE item_id=NEW.id;
          ${populate("p", true)} ${populate("c", true)}
        END;
        CREATE TRIGGER library_track_delete AFTER DELETE ON library_items BEGIN
          DELETE FROM library_track_lookup WHERE item_id=OLD.id;
        END;
      `);
      db.prepare("INSERT OR REPLACE INTO library_track_revision VALUES(1, ?)").run(revision);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function hasTrackMembership(db: DatabaseSync) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='library_track_lookup' AND type='table'").get());
}
