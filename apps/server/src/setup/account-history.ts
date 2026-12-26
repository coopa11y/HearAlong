import type { DatabaseSync } from "node:sqlite";
import type { ListeningHistoryEntry } from "@hearalong/shared";

const historyLimit = 100;

export class AccountHistory {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS listening_history (
        account_id TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT, listened_at INTEGER NOT NULL,
        PRIMARY KEY(account_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS listening_history_recent ON listening_history(account_id, listened_at DESC, item_id);
      CREATE TABLE IF NOT EXISTS history_clears (account_id TEXT PRIMARY KEY, generation INTEGER NOT NULL);
    `);
  }

  generation(id: string): number {
    const row = this.db.prepare("SELECT generation FROM history_clears WHERE account_id = ?").get(id);
    return Number(row?.generation ?? 0);
  }

  record(id: string, entry: Omit<ListeningHistoryEntry, "listenedAt">, generation = this.generation(id)): void {
    // Check the generation in the write itself. A late provider reply must
    // neither recreate a deleted row nor overwrite a newer listen.
    const result = this.db
      .prepare(
        `INSERT INTO listening_history (account_id, item_id, title, subtitle, listened_at)
         SELECT ?, ?, ?, ?, ? WHERE ? = COALESCE((SELECT generation FROM history_clears WHERE account_id = ?), 0)
         ON CONFLICT(account_id, item_id) DO UPDATE SET
           title=excluded.title, subtitle=excluded.subtitle, listened_at=excluded.listened_at`,
      )
      .run(
        id,
        entry.itemId,
        entry.title.slice(0, 300),
        entry.subtitle?.slice(0, 300) ?? null,
        Date.now(),
        generation,
        id,
      );
    if (!result.changes) return;
    this.db
      .prepare(
        `DELETE FROM listening_history WHERE account_id=? AND item_id NOT IN (
           SELECT item_id FROM listening_history WHERE account_id=? ORDER BY listened_at DESC, item_id LIMIT ?
         )`,
      )
      .run(id, id, historyLimit);
  }

  list(id: string): ListeningHistoryEntry[] {
    const rows = this.db
      .prepare(
        `SELECT item_id AS itemId, title, subtitle, listened_at AS time
         FROM listening_history WHERE account_id = ? ORDER BY listened_at DESC, item_id LIMIT ?`,
      )
      .all(id, historyLimit) as unknown as Array<Omit<ListeningHistoryEntry, "listenedAt"> & { time: number }>;
    return rows.map(({ time, ...entry }) => ({ ...entry, listenedAt: new Date(time).toISOString() }));
  }

  clear(id: string): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare(
          `INSERT INTO history_clears (account_id, generation) VALUES (?, 1)
           ON CONFLICT(account_id) DO UPDATE SET generation=generation+1`,
        )
        .run(id);
      this.db.prepare("DELETE FROM listening_history WHERE account_id = ?").run(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
