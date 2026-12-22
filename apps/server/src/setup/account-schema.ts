import type { DatabaseSync } from "node:sqlite";
import type { AccountRole, ManagedAccount } from "@hearalong/shared";

export interface AccountRow {
  id: string;
  username: string;
  role: AccountRole;
  emby_user_id: string | null;
  emby_device_id: string | null;
  grant_source: string | null;
  enabled: number;
  salt: string;
  hash: string;
  temporary_expires: number | null;
}

export const toAccount = (row: AccountRow): ManagedAccount => ({
  id: row.id,
  username: row.username,
  role: row.role,
  owner: false,
  enabled: row.enabled === 1,
  embyUserId: row.emby_user_id,
  embyDeviceId: row.emby_device_id,
  grantSource: row.grant_source,
  ...(row.temporary_expires ? { temporaryPasswordExpiresAt: new Date(row.temporary_expires).toISOString() } : {}),
});

export function initializeAccountSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, username TEXT NOT NULL, login TEXT UNIQUE NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin','listener')), enabled INTEGER NOT NULL DEFAULT 1,
      emby_user_id TEXT, emby_device_id TEXT, grant_source TEXT, salt TEXT NOT NULL, hash TEXT NOT NULL,
      language TEXT NOT NULL DEFAULT 'eng', behavior TEXT NOT NULL DEFAULT 'always', temporary_expires INTEGER
    );
    CREATE TABLE IF NOT EXISTS account_sessions (
      hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires INTEGER NOT NULL, remembered INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS account_sessions_account ON account_sessions(account_id, expires);
    CREATE INDEX IF NOT EXISTS account_sessions_expiry ON account_sessions(expires);
    CREATE TABLE IF NOT EXISTS account_media_grants (
      account_id TEXT NOT NULL, source TEXT NOT NULL, user_id TEXT, device_id TEXT, plex_profile TEXT,
      PRIMARY KEY(account_id, source)
    );
    CREATE TABLE IF NOT EXISTS listening_history (
      account_id TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT, listened_at INTEGER NOT NULL,
      PRIMARY KEY(account_id, item_id)
    );
    CREATE INDEX IF NOT EXISTS listening_history_recent ON listening_history(account_id, listened_at DESC, item_id);
    CREATE TABLE IF NOT EXISTS security_events (
      id INTEGER PRIMARY KEY, time INTEGER NOT NULL, actor TEXT, target TEXT,
      action TEXT NOT NULL, correlation TEXT NOT NULL, status INTEGER NOT NULL, server_id TEXT, revision TEXT
    );
  `);
  const accountColumns = new Set(
    db
      .prepare("PRAGMA table_info(accounts)")
      .all()
      .map(column => column.name),
  );
  if (
    !db
      .prepare("PRAGMA table_info(account_media_grants)")
      .all()
      .some(column => column.name === "plex_profile")
  ) {
    db.exec("ALTER TABLE account_media_grants ADD COLUMN plex_profile TEXT");
  }
  if (!accountColumns.has("grant_source")) db.exec("ALTER TABLE accounts ADD COLUMN grant_source TEXT");
  if (!accountColumns.has("temporary_expires")) db.exec("ALTER TABLE accounts ADD COLUMN temporary_expires INTEGER");
  if (
    !db
      .prepare("PRAGMA table_info(account_sessions)")
      .all()
      .some(column => column.name === "remembered")
  ) {
    db.exec("ALTER TABLE account_sessions ADD COLUMN remembered INTEGER NOT NULL DEFAULT 1");
  }
  const auditColumns = new Set(
    db
      .prepare("PRAGMA table_info(security_events)")
      .all()
      .map(column => column.name),
  );
  for (const column of ["server_id", "revision"]) {
    if (!auditColumns.has(column)) db.exec(`ALTER TABLE security_events ADD COLUMN ${column} TEXT`);
  }
  // Keep the columns readable by older builds, but never leave a stale grant there.
  db.exec(`BEGIN IMMEDIATE;
    INSERT OR IGNORE INTO account_media_grants (account_id, source, user_id, device_id)
      SELECT id, grant_source, emby_user_id, emby_device_id FROM accounts
      WHERE role = 'listener' AND grant_source IS NOT NULL AND grant_source != '';
    UPDATE accounts SET emby_user_id = NULL, emby_device_id = NULL, grant_source = NULL
      WHERE emby_user_id IS NOT NULL OR emby_device_id IS NOT NULL OR grant_source IS NOT NULL;
    COMMIT;`);
}
