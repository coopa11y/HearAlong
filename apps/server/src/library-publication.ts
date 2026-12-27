import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

// Publish a complete provider snapshot and its page revision atomically.
export function publishImport(database: DatabaseSync, source: string): boolean {
  database.exec("BEGIN IMMEDIATE");
  try {
    const sourceChanged =
      database.prepare("SELECT value FROM library_meta WHERE key='authorizationSource'").get()?.value !== source;
    if (sourceChanged)
      database.exec(
        "DELETE FROM library_items; DELETE FROM library_meta WHERE key IN ('lastScanAt', 'lastVerifiedAt')",
      );
    database.exec("DELETE FROM library_meta WHERE key='availabilityRevision'");
    // A replacement cut can keep its filename. Only reuse enrichment for the same paths and tracks.
    const unchangedSource =
      "(library_items.media_path,library_items.primary_tracks) IS (excluded.media_path,excluded.primary_tracks)";
    const changed = database
      .prepare(
        `
        INSERT INTO library_items(id,media_type,title,series_name,series_id,season_number,episode_number,media_path,primary_tracks,updated_at)
        SELECT id,media_type,title,series_name,series_id,season_number,episode_number,media_path,primary_tracks,?
        FROM library_stage WHERE true
        ON CONFLICT(id) DO UPDATE SET media_type=excluded.media_type,title=excluded.title,series_name=excluded.series_name,series_id=excluded.series_id,
          season_number=excluded.season_number,episode_number=excluded.episode_number,media_path=excluded.media_path,
          primary_tracks=excluded.primary_tracks,
          companion_status=CASE WHEN ${unchangedSource} THEN library_items.companion_status ELSE 'scanning' END,
          edition_statuses=CASE WHEN ${unchangedSource} THEN library_items.edition_statuses END,
          companion_tracks=CASE WHEN ${unchangedSource} THEN library_items.companion_tracks ELSE '[]' END,
          updated_at=excluded.updated_at
        WHERE (library_items.media_type,library_items.title,library_items.series_name,library_items.series_id,library_items.season_number,
               library_items.episode_number,library_items.media_path,library_items.primary_tracks)
          IS NOT (excluded.media_type,excluded.title,excluded.series_name,excluded.series_id,excluded.season_number,
                  excluded.episode_number,excluded.media_path,excluded.primary_tracks)
      `,
      )
      .run(new Date().toISOString()).changes;
    const removed = database
      .prepare("DELETE FROM library_items WHERE id NOT IN (SELECT id FROM library_stage)")
      .run().changes;
    const write = database.prepare("INSERT OR REPLACE INTO library_meta(key,value) VALUES(?,?)");
    write.run("authorizationSource", source);
    const modified = sourceChanged || changed > 0 || removed > 0;
    if (modified) write.run("catalogRevision", randomUUID());
    database.exec("COMMIT");
    return modified;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
