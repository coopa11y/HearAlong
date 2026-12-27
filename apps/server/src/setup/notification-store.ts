import type { DatabaseSync } from "node:sqlite";

// The scope is chosen from a server-generated alert, never from the HTTP body.
export type AlertAudience = { scope: "installation" } | { scope: "personal"; recipient: string };

export class NotificationStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS notification_ack (
      audience TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (audience, id)
    ); CREATE TABLE IF NOT EXISTS notification_conditions (id TEXT PRIMARY KEY, since INTEGER NOT NULL);`);
  }

  private key(audience: AlertAudience, administrator: string): string | null {
    return audience.scope === "installation"
      ? "installation"
      : audience.recipient === administrator
        ? `account:${administrator}`
        : null;
  }

  hidden(id: string, audience: AlertAudience, administrator: string): boolean {
    const key = this.key(audience, administrator);
    return (
      !key || Boolean(this.db.prepare("SELECT 1 FROM notification_ack WHERE audience = ? AND id = ?").get(key, id))
    );
  }

  acknowledge(id: string, audience: AlertAudience, administrator: string): boolean {
    const key = this.key(audience, administrator);
    if (!key) return false;
    if (!this.db.prepare("INSERT OR IGNORE INTO notification_ack VALUES (?, ?, ?)").run(key, id, Date.now()).changes)
      return false;
    this.db.exec(
      "DELETE FROM notification_ack WHERE rowid IN (SELECT rowid FROM notification_ack ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET 4096)",
    );
    return true;
  }

  retainProviderConditions(keys: string[]): void {
    this.db
      .prepare(
        "DELETE FROM notification_conditions WHERE id LIKE 'provider:%' AND id NOT IN (SELECT value FROM json_each(?))",
      )
      .run(JSON.stringify(keys));
  }

  clearProviderConditions(slot: string): void {
    this.db
      .prepare("DELETE FROM notification_conditions WHERE id = ? OR id LIKE ?")
      .run(`provider:${slot}`, `provider:${slot}:%`);
  }

  since(id: string, active: boolean, now = Date.now()): string | null {
    if (!active) {
      this.db.prepare("DELETE FROM notification_conditions WHERE id = ?").run(id);
      return null;
    }
    const existing = this.db.prepare("SELECT since FROM notification_conditions WHERE id = ?").get(id);
    if (existing) return new Date(Number(existing.since)).toISOString();
    this.db.prepare("INSERT INTO notification_conditions VALUES (?, ?)").run(id, now);
    return new Date(now).toISOString();
  }
}
