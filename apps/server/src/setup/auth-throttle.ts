import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

export interface FailureBudget {
  key: string;
  maximum: number;
}
const capacity = 8_192;
const trackingWindow = 30 * 60_000;
export const failureBudget = (scope: string, identifier: string, maximum = 5): FailureBudget => ({
  key: scope + ":" + createHash("sha256").update(identifier).digest("hex"),
  maximum,
});

export class AuthThrottle {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS auth_throttle (
      bucket TEXT PRIMARY KEY, failures INTEGER NOT NULL, blocked_until INTEGER NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS auth_throttle_expiry ON auth_throttle(expires);`);
  }

  retryAfter(budgets: FailureBudget[], now = Date.now()): number {
    this.db.prepare("DELETE FROM auth_throttle WHERE expires <= ?").run(now);
    const lookup = this.db.prepare("SELECT blocked_until FROM auth_throttle WHERE bucket=?");
    let latest = 0;
    let missing = 0;
    for (const budget of budgets) {
      const row = lookup.get(budget.key);
      if (!row) missing++;
      else latest = Math.max(latest, Number(row.blocked_until));
    }
    if (missing) {
      const count = Number(this.db.prepare("SELECT COUNT(*) AS n FROM auth_throttle").get()?.n);
      if (count + missing > capacity) return Math.max(60, Math.ceil((latest - now) / 1000));
    }
    return Math.max(0, Math.ceil((latest - now) / 1000));
  }

  failure(budgets: FailureBudget[], now = Date.now()): void {
    if (this.retryAfter(budgets, now)) return;
    const lookup = this.db.prepare("SELECT failures FROM auth_throttle WHERE bucket=?");
    const save = this.db.prepare("INSERT OR REPLACE INTO auth_throttle VALUES(?,?,?,?)");
    for (const { key, maximum } of budgets) {
      const failures = Number(lookup.get(key)?.failures ?? 0) + 1;
      const delay = failures < maximum ? 0 : Math.min(900_000, 60_000 * 2 ** (failures - maximum));
      save.run(key, failures, now + delay, now + trackingWindow);
    }
  }

  clear(budget: FailureBudget): void {
    this.db.prepare("DELETE FROM auth_throttle WHERE bucket=?").run(budget.key);
  }
}
