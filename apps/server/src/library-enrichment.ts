import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { CompanionStatus, MediaProvider } from "@hearalong/shared";
import type { EmbyItem } from "./emby.js";
import type { resolveCompanionAudio } from "./media.js";
import { inspectEditions } from "./library-import.js";

export async function enrichCatalog(
  database: DatabaseSync,
  items: EmbyItem[],
  provider: MediaProvider,
  stop: () => boolean,
  dependencies: { resolve: typeof resolveCompanionAudio; invalidate: () => void },
) {
  const update = database.prepare(`
      UPDATE library_items SET companion_tracks=?, companion_status=?, edition_statuses=? WHERE id=?
        AND (companion_tracks IS NOT ? OR companion_status IS NOT ? OR edition_statuses IS NOT ?)
    `);
  const pending: Array<[string, CompanionStatus, string | null, string]> = [];
  let lastFlush = Date.now();
  const flush = () => {
    if (!pending.length) return;
    let changed = false;
    database.exec("BEGIN IMMEDIATE");
    try {
      for (const [tracks, status, editions, id] of pending) {
        if (update.run(tracks, status, editions, id, tracks, status, editions).changes > 0) changed = true;
      }
      if (changed)
        database
          .prepare("INSERT OR REPLACE INTO library_meta(key,value) VALUES('catalogRevision',?)")
          .run(randomUUID());
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
    pending.length = 0;
    lastFlush = Date.now();
    if (changed) dependencies.invalidate();
  };
  let cursor = 0;
  const worker = async () => {
    while (cursor < items.length && !stop()) {
      const item = items[cursor++];
      if (!item) return;
      const { details, status, editionStatuses } = await inspectEditions(item, dependencies.resolve, stop);
      if (stop()) return;
      pending.push([details, status, editionStatuses, `${provider}:${item.Id}`]);
      if (pending.length >= 128 || Date.now() - lastFlush >= 250) flush();
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, items.length) }, worker));
  if (!stop()) flush();
}
