import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AccountRole, ListeningHistoryEntry, ManagedAccount, PlaybackPreferences } from "@hearalong/shared";
import type { SecretDigest } from "./crypto.js";
import { openPrivateDatabase } from "../private-database.js";
import { AuthThrottle } from "./auth-throttle.js";
import type { SecurityEvent } from "./security-audit.js";
import { NotificationStore } from "./notification-store.js";
import { AccountAvatars } from "./account-avatar.js";
import { AccountPlaybackStore, defaultPreferences } from "./account-playback-store.js";
import type { PlexProfile } from "../plex-profile.js";
import { sealPlexProfile } from "./plex-profile-cipher.js";
import { withMediaGrant } from "./account-media-grants.js";
import { quarantineRestoredAccess } from "./account-restore-store.js";

export const OWNER_ID = "owner";
export const CLAIM_ID = "setup-claim";
export const RESET_ID = "password-reset";
export const normalizeUsername = (value: string): string => value.trim().normalize("NFKC").toLowerCase();

interface AccountRow {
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

const toAccount = (row: AccountRow): ManagedAccount => ({
  id: row.id, username: row.username, role: row.role, owner: false, enabled: row.enabled === 1,
  embyUserId: row.emby_user_id, embyDeviceId: row.emby_device_id, grantSource: row.grant_source,
  ...(row.temporary_expires ? { temporaryPasswordExpiresAt: new Date(row.temporary_expires).toISOString() } : {}),
});
const sha = (token: string): string => createHash("sha256").update(token).digest("hex");
const historyLimit = 100;
export type ListenerGrant = Pick<ManagedAccount, "embyUserId" | "embyDeviceId" | "grantSource"> & { plex?: PlexProfile };

export class AccountStore {
  private readonly db: DatabaseSync;
  readonly throttle: AuthThrottle;
  readonly notifications: NotificationStore;
  readonly avatars: AccountAvatars;
  private readonly playback: AccountPlaybackStore;
  private auditWrites = 0;

  constructor(filename: string, private readonly plexKey: () => string | undefined = () => undefined) {
    this.db = openPrivateDatabase(filename);
    this.throttle = new AuthThrottle(this.db);
    this.notifications = new NotificationStore(this.db);
    this.avatars = new AccountAvatars(this.db);
    this.db.exec(`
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
    const accountColumns = new Set(this.db.prepare("PRAGMA table_info(accounts)").all().map(column => column.name));
    if (!this.db.prepare("PRAGMA table_info(account_media_grants)").all().some(column => column.name === "plex_profile")) {
      this.db.exec("ALTER TABLE account_media_grants ADD COLUMN plex_profile TEXT");
    }
    if (!accountColumns.has("grant_source")) this.db.exec("ALTER TABLE accounts ADD COLUMN grant_source TEXT");
    if (!accountColumns.has("temporary_expires")) this.db.exec("ALTER TABLE accounts ADD COLUMN temporary_expires INTEGER");
    if (!this.db.prepare("PRAGMA table_info(account_sessions)").all().some(column => column.name === "remembered")) {
      this.db.exec("ALTER TABLE account_sessions ADD COLUMN remembered INTEGER NOT NULL DEFAULT 1");
    }
    const auditColumns = new Set(this.db.prepare("PRAGMA table_info(security_events)").all().map(column => column.name));
    for (const column of ["server_id", "revision"]) {
      if (!auditColumns.has(column)) this.db.exec(`ALTER TABLE security_events ADD COLUMN ${column} TEXT`);
    }
    // Keep the columns readable by older builds, but never leave a stale grant there.
    this.db.exec(`BEGIN IMMEDIATE;
      INSERT OR IGNORE INTO account_media_grants (account_id, source, user_id, device_id)
        SELECT id, grant_source, emby_user_id, emby_device_id FROM accounts
        WHERE role = 'listener' AND grant_source IS NOT NULL AND grant_source != '';
      UPDATE accounts SET emby_user_id = NULL, emby_device_id = NULL, grant_source = NULL
        WHERE emby_user_id IS NOT NULL OR emby_device_id IS NOT NULL OR grant_source IS NOT NULL;
      COMMIT;`);
    this.playback = new AccountPlaybackStore(this.db, OWNER_ID);
  }

  close(): void { this.db.close(); }

  audit(event: SecurityEvent, status: number): void {
    this.db.prepare("INSERT INTO security_events(time,actor,target,action,correlation,status,server_id,revision) VALUES(?,?,?,?,?,?,?,?)")
      .run(Date.now(), event.actor, event.target, event.action, event.correlation, status, event.serverId, event.revision);
    if (this.auditWrites++ % 128 === 0) this.db.prepare(`DELETE FROM security_events
      WHERE time < ? OR id <= (SELECT id FROM security_events ORDER BY id DESC LIMIT 1 OFFSET 9999)`)
      .run(Date.now() - 90 * 86_400_000);
  }

  recentSecurityEvents() {
    return this.db.prepare("SELECT time,actor,target,action,correlation,status,server_id AS serverId,revision FROM security_events ORDER BY id DESC LIMIT 50").all();
  }

  revokeEverySession(): void { this.db.exec("DELETE FROM account_sessions"); }

  quarantineRestoredAccess(): void { quarantineRestoredAccess(this.db); }

  list(): ManagedAccount[] {
    return (this.db.prepare("SELECT * FROM accounts ORDER BY login").all() as unknown as AccountRow[]).map(toAccount);
  }

  account(id: string): ManagedAccount | null {
    const row = this.byId(id);
    return row ? toAccount(row) : null;
  }

  credentials(username: string): { account: ManagedAccount; digest: SecretDigest; temporaryExpires: number | null } | null {
    const row = this.db.prepare("SELECT * FROM accounts WHERE login = ?").get(normalizeUsername(username)) as unknown as AccountRow | undefined;
    return row ? { account: toAccount(row), digest: { salt: row.salt, hash: row.hash }, temporaryExpires: row.temporary_expires } : null;
  }

  create(username: string, role: AccountRole, grant: ListenerGrant, digest: SecretDigest): ManagedAccount {
    const id = randomUUID();
    this.updateAccountAndRevoke(id, () => {
      const result = this.db.prepare("INSERT OR IGNORE INTO accounts(id,username,login,role,salt,hash) VALUES(?,?,?,?,?,?)")
        .run(id, username, normalizeUsername(username), role, digest.salt, digest.hash);
      if (!result.changes) throw new Error("That username is already in use.");
      if (role === "listener" && grant.grantSource) this.writeGrant(id, grant.grantSource, grant);
    });
    const account = this.account(id)!;
    return grant.grantSource ? this.forMediaServer(account, grant.grantSource) : account;
  }

  setEnabled(id: string, enabled: boolean): void {
    this.changeManagedAccount(id, { enabled });
  }

  linkListener(id: string, grant: ListenerGrant): void {
    const source = grant.grantSource;
    if (!source) throw new Error("A media server grant must be scoped to a verified server.");
    this.updateAccountAndRevoke(id, () => this.writeGrant(id, source, grant));
  }

  private writeGrant(id: string, source: string, grant: ListenerGrant): void {
    if (grant.plex && (grant.embyUserId !== grant.plex.userId || grant.embyDeviceId)) throw new Error("Invalid Plex profile grant.");
    const encrypted = grant.plex ? sealPlexProfile(grant.plex, this.plexKey(), id, source) : null;
    this.db.prepare(`INSERT OR REPLACE INTO account_media_grants(account_id, source, user_id, device_id, plex_profile)
        SELECT id, ?, ?, ?, ? FROM accounts WHERE id = ? AND role = 'listener'`)
        .run(source, grant.embyUserId, grant.embyDeviceId, encrypted, id);
  }

  revokeMediaGrant(id: string, source: string): void {
    this.db.prepare("DELETE FROM account_media_grants WHERE account_id = ? AND source = ?").run(id, source);
  }

  revokeMediaServerGrants(source: string): void {
    this.db.prepare("DELETE FROM account_media_grants WHERE source = ?").run(source);
  }

  forMediaServer(account: ManagedAccount, source: string): ManagedAccount {
    return withMediaGrant(this.db, account, source, this.plexKey);
  }

  setPassword(id: string, digest: SecretDigest): void {
    this.changeManagedAccount(id, { digest });
  }

  changeManagedAccount(id: string, { digest, enabled, temporaryExpires = null }: {
    digest?: SecretDigest; enabled?: boolean; temporaryExpires?: number | null;
  }): void {
    this.updateAccountAndRevoke(id, () => {
      if (digest) this.db.prepare("UPDATE accounts SET salt = ?, hash = ?, temporary_expires = ? WHERE id = ?")
        .run(digest.salt, digest.hash, temporaryExpires, id);
      if (enabled !== undefined) this.db.prepare("UPDATE accounts SET enabled = ? WHERE id = ?").run(Number(enabled), id);
    });
  }

  private updateAccountAndRevoke(id: string, update: () => unknown): void {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      update();
      this.revokeAll(id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  upgradeDigest(id: string, old: SecretDigest, next: SecretDigest): boolean {
    return Boolean(this.db.prepare("UPDATE accounts SET salt=?, hash=? WHERE id=? AND enabled=1 AND salt=? AND hash=?")
      .run(next.salt, next.hash, id, old.salt, old.hash).changes);
  }

  preferences(id: string): PlaybackPreferences {
    return this.playback.get(id) ?? { ...defaultPreferences };
  }

  ownerPreferences(): PlaybackPreferences | undefined {
    return this.playback.get(OWNER_ID);
  }

  savePreferences(id: string, value: PlaybackPreferences): void {
    this.playback.save(id, value);
  }

  issueSession(id: string, expires: number, remembered = false): string {
    const token = randomBytes(32).toString("base64url");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare("DELETE FROM account_sessions WHERE expires <= ?").run(Date.now());
      this.db.prepare("INSERT INTO account_sessions(hash, account_id, expires, remembered) VALUES (?, ?, ?, ?)")
        .run(sha(token), id, expires, Number(remembered));
      this.db.prepare(`DELETE FROM account_sessions WHERE account_id = ? AND rowid IN (
        SELECT rowid FROM account_sessions WHERE account_id = ? ORDER BY rowid DESC LIMIT -1 OFFSET 20
      )`).run(id, id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return token;
  }

  session(token: string): { accountId: string; expires: number; remembered: boolean } | null {
    if (!/^[\w-]{43}$/.test(token)) return null;
    const row = this.db.prepare("SELECT account_id, expires, remembered FROM account_sessions WHERE hash = ? AND expires > ?")
      .get(sha(token), Date.now()) as { account_id: string; expires: number; remembered: number } | undefined;
    return row ? { accountId: row.account_id, expires: row.expires, remembered: row.remembered === 1 } : null;
  }

  revoke(token: string): void { this.db.prepare("DELETE FROM account_sessions WHERE hash = ?").run(sha(token)); }
  revokeAll(id: string): void {
    this.db.prepare("DELETE FROM account_sessions WHERE account_id IN (?, ?)").run(id, `${RESET_ID}:${id}`);
  }
  revokeOtherSessions(id: string, token: string): void {
    this.db.prepare("DELETE FROM account_sessions WHERE account_id = ? AND hash != ?").run(id, sha(token));
  }
  revokeOwnershipSessions(): void {
    this.db.prepare("DELETE FROM account_sessions WHERE account_id IN (?, ?) OR account_id LIKE ? OR account_id LIKE ?")
      .run(OWNER_ID, CLAIM_ID, `${OWNER_ID}:%`, `${CLAIM_ID}:%`);
  }

  record(id: string, entry: Omit<ListeningHistoryEntry, "listenedAt">): void {
    this.db.prepare(`INSERT INTO listening_history VALUES(?, ?, ?, ?, ?)
      ON CONFLICT(account_id, item_id) DO UPDATE SET title=excluded.title, subtitle=excluded.subtitle, listened_at=excluded.listened_at`)
      .run(id, entry.itemId, entry.title.slice(0, 300), entry.subtitle?.slice(0, 300) ?? null, Date.now());
    this.db.prepare(`DELETE FROM listening_history WHERE account_id=? AND item_id NOT IN (
      SELECT item_id FROM listening_history WHERE account_id=? ORDER BY listened_at DESC, item_id LIMIT ?
    )`).run(id, id, historyLimit);
  }

  history(id: string): ListeningHistoryEntry[] {
    const rows = this.db.prepare(`SELECT item_id AS itemId, title, subtitle, listened_at AS time
      FROM listening_history WHERE account_id = ? ORDER BY listened_at DESC, item_id LIMIT ?`)
      .all(id, historyLimit) as unknown as Array<Omit<ListeningHistoryEntry, "listenedAt"> & { time: number }>;
    return rows.map(({ time, ...entry }) => ({ ...entry, listenedAt: new Date(time).toISOString() }));
  }

  clearHistory(id: string): void { this.db.prepare("DELETE FROM listening_history WHERE account_id = ?").run(id); }

  private byId(id: string): AccountRow | undefined {
    return this.db.prepare("SELECT * FROM accounts WHERE id = ?").get(id) as unknown as AccountRow | undefined;
  }
}
