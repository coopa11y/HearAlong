import path from "node:path";
import { randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { AccountStore, normalizeUsername } from "./accounts.js";
import { acquireConfigLease } from "./config-lease.js";
import { hashAccountPassword } from "./crypto.js";
import { readSetupPair, SetupStore } from "./store.js";
import { resetOwnerPassword } from "./reset-owner-password.js";
import { beginRestore, pendingRestore } from "./restore-guard.js";
import { finishRestore } from "./restore-access.js";

export async function recoverOwner(root: string, backup: string, password: string): Promise<void> {
  if (password.trim().length < 12 || password.length > 1024)
    throw new Error("Supply a fresh owner password of 12 to 1024 characters.");
  if (path.resolve(root) === path.resolve(backup)) throw new Error("Supply a separate trusted backup directory.");
  const pair = await readSetupPair(path.resolve(backup));
  if (!pair.secrets.ownerPasswordHash || !pair.configuration.owner.name)
    throw new Error("The backup must be from an already-claimed installation.");
  const digest = await hashAccountPassword(password);
  const release = acquireConfigLease(root);
  try {
    if (await pendingRestore(root)) throw new Error("Finish the guarded backup restore with --finish-restore.");
    const db = new AccountStore(path.join(root, "accounts.sqlite"));
    try {
      if (db.credentials(normalizeUsername(pair.configuration.owner.name)))
        throw new Error("The backup owner name conflicts with an existing account.");
      const store = new SetupStore(root);
      store.configuration = pair.configuration;
      store.configuration.arrIntegration.enabled = false;
      store.secrets = {
        ...pair.secrets,
        ownerPasswordHash: digest.hash,
        ownerPasswordSalt: digest.salt,
        ownerSessionSigningKey: randomBytes(32).toString("base64url"),
        setupCodeHash: "",
        setupCodeSalt: "",
      };
      // Revoke before publishing new credentials. Both operations can safely be
      // repeated after interruption while the app remains stopped.
      db.revokeEverySession();
      await store.publishWorkerPolicy(true);
      await store.save();
    } finally {
      db.close();
    }
  } finally {
    release();
  }
}

export function reviewOwnerRecovery(root: string) {
  const filename = path.join(root, "accounts.sqlite");
  const info = lstatSync(filename, { throwIfNoEntry: false });
  if (!info)
    return {
      accountDatabase: "absent",
      administrators: [],
      listeners: [],
      grants: [],
      activeSessions: 0,
      recentSecurityEvents: [],
    };
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))) {
    throw new Error("Recovery review requires a private, application-owned account database.");
  }
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec("BEGIN");
    const administrators = db
      .prepare("SELECT id, username, enabled FROM accounts WHERE role='admin' ORDER BY login")
      .all()
      .map(row => ({ ...row, enabled: row.enabled === 1 }));
    const listeners = db
      .prepare("SELECT id, username, enabled FROM accounts WHERE role='listener' ORDER BY login")
      .all()
      .map(row => ({ ...row, enabled: row.enabled === 1 }));
    const grantColumns = new Set(
      db
        .prepare("PRAGMA table_info(account_media_grants)")
        .all()
        .map(row => row.name),
    );
    const grants = grantColumns.size
      ? db
          .prepare(
            `SELECT a.username, g.source AS serverScope, g.user_id AS profile, g.device_id AS device,
      ${grantColumns.has("plex_profile") ? "g.plex_profile IS NOT NULL" : "0"} AS linkedPlexProfile
      FROM account_media_grants g JOIN accounts a ON a.id=g.account_id ORDER BY a.login,g.source`,
          )
          .all()
      : [];
    const accountColumns = new Set(
      db
        .prepare("PRAGMA table_info(accounts)")
        .all()
        .map(row => row.name),
    );
    const legacyGrants = ["grant_source", "emby_user_id", "emby_device_id"].every(column => accountColumns.has(column))
      ? db
          .prepare(
            `SELECT username, grant_source AS serverScope, emby_user_id AS profile, emby_device_id AS device, 0 AS linkedPlexProfile
        FROM accounts WHERE role='listener' AND grant_source IS NOT NULL ORDER BY login`,
          )
          .all()
      : [];
    const activeSessions = Number(
      db.prepare("SELECT count(*) AS n FROM account_sessions WHERE expires>?").get(Date.now())?.n,
    );
    const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name='security_events'").get();
    const columns = tables
      ? new Set(
          db
            .prepare("PRAGMA table_info(security_events)")
            .all()
            .map(row => row.name),
        )
      : new Set();
    const recentSecurityEvents = tables
      ? db
          .prepare(
            `SELECT time,actor,target,action,correlation,status,${columns.has("server_id") ? "server_id" : "NULL"} AS serverId,
      ${columns.has("revision") ? "revision" : "NULL"} AS revision FROM security_events ORDER BY id DESC LIMIT 50`,
          )
          .all()
      : [];
    return {
      accountDatabase: "read-only",
      administrators,
      listeners,
      grants: [...grants, ...legacyGrants],
      activeSessions,
      recentSecurityEvents,
    };
  } catch (cause) {
    throw new Error(
      "The account database could not be reviewed without migration. Use a supported configuration backup.",
      { cause },
    );
  } finally {
    db.close();
  }
}

async function runRecoveryCli(root: string, backup?: string, option?: string): Promise<void> {
  if (backup === "--begin-restore" && !option) {
    await beginRestore(root);
    console.log("Restore guard installed. Restore the trusted backup here, review access, then run --finish-restore.");
    return;
  }
  if (backup === "--review") {
    console.log(JSON.stringify(reviewOwnerRecovery(root), null, 2));
    return;
  }
  if (!backup || process.stdin.isTTY || option) {
    throw new Error(
      "Stop HearAlong. Use --begin-restore on a new volume and --finish-restore with a private password input, --reset-owner for intact state, or a trusted backup path for damaged state.",
    );
  }
  let password = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    password += String(chunk);
    if (password.length > 1026) throw new Error("Password input is too long.");
  }
  const fresh = password.replace(/\r?\n$/, "");
  if (backup === "--finish-restore") {
    await finishRestore(root, fresh);
    console.log(
      "Restore reconciled: new owner password, all sessions and grants revoked, and managed accounts disabled. Reapprove access after signing in as owner.",
    );
    return;
  }
  if (backup === "--reset-owner") {
    await resetOwnerPassword(root, fresh);
    console.log("Owner password reset. Existing configuration, media server connections, and accounts were preserved.");
    return;
  }
  await recoverOwner(root, backup, fresh);
  console.log(
    "Owner recovered, all sessions revoked, and the stored legacy Arr policy disabled. This does not change the Compose search opt-in. Keep the controller stopped and HEARALONG_COMPANION_SEARCH=0 until you verify access and bindings. Restart HearAlong before signing in.",
  );
  console.log("Review delegated administrators and remaining sessions with this command's --review option.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await runRecoveryCli(process.env.HEARALONG_CONFIG_DIR ?? "/config", process.argv[2], process.argv[3]).catch(
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : "Owner recovery failed.");
      process.exitCode = 1;
    },
  );
}
