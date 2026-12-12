import type { DatabaseSync } from "node:sqlite";

/** An archive cannot prove that delegated access is still authorized. */
export function quarantineRestoredAccess(db: DatabaseSync) {
  db.exec("PRAGMA synchronous=FULL; BEGIN IMMEDIATE");
  try {
    db.exec(`
      DELETE FROM account_sessions;
      DELETE FROM account_media_grants;
      UPDATE accounts SET enabled=0, salt='', hash='', temporary_expires=NULL,
        emby_user_id=NULL, emby_device_id=NULL, grant_source=NULL;
      COMMIT;
    `);
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}
