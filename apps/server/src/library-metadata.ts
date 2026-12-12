import type { DatabaseSync } from "node:sqlite";

export function reconcileInterruptedScan(db: DatabaseSync): void {
  const marker = db.prepare("SELECT value FROM library_meta WHERE key = 'scanning'").get();
  if (marker?.value !== "true") return;
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("INSERT OR REPLACE INTO library_meta VALUES ('scanning', 'false'), ('lastFailureAt', ?)")
      .run(new Date().toISOString());
    db.exec("UPDATE library_items SET companion_status = 'error' WHERE companion_status = 'scanning'; COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
