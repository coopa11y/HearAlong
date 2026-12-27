import type { DatabaseSync } from "node:sqlite";
import type { SecurityEvent } from "./security-audit.js";

export class AccountSecurityLog {
  private auditWrites = 0;

  constructor(private readonly db: DatabaseSync) {}

  audit(event: SecurityEvent, status: number): void {
    this.db
      .prepare(
        "INSERT INTO security_events(time,actor,target,action,correlation,status,server_id,revision) VALUES(?,?,?,?,?,?,?,?)",
      )
      .run(
        Date.now(),
        event.actor,
        event.target,
        event.action,
        event.correlation,
        status,
        event.serverId,
        event.revision,
      );
    if (this.auditWrites++ % 128 === 0)
      this.db
        .prepare(
          `DELETE FROM security_events
      WHERE time < ? OR id <= (SELECT id FROM security_events ORDER BY id DESC LIMIT 1 OFFSET 9999)`,
        )
        .run(Date.now() - 90 * 86_400_000);
  }

  recentSecurityEvents() {
    return this.db
      .prepare(
        "SELECT time,actor,target,action,correlation,status,server_id AS serverId,revision FROM security_events ORDER BY id DESC LIMIT 50",
      )
      .all();
  }
}
