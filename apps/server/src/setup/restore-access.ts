import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { lstat, unlink } from "node:fs/promises";
import { AccountStore, OWNER_ID } from "./accounts.js";
import { acquireConfigLease } from "./config-lease.js";
import { hashAccountPassword, verifyAccountPassword } from "./crypto.js";
import { pendingRestore, restoreMarkerPath } from "./restore-guard.js";
import { syncDirectory } from "./state-files.js";
import { readSetupPair, SetupStore } from "./store.js";

async function requirePrivateFile(filename: string) {
  const info = await lstat(filename);
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))) {
    throw new Error("Restore requires private, application-owned configuration and account files.");
  }
}

export async function finishRestore(root: string, password: string) {
  if (password.trim().length < 12 || password.length > 1024)
    throw new Error("Supply a fresh owner password of 12 to 1024 characters.");
  const release = acquireConfigLease(root);
  try {
    if (!(await pendingRestore(root)))
      throw new Error("No guarded restore is pending. Start with --begin-restore on a new volume.");
    const database = path.join(root, "accounts.sqlite");
    await requirePrivateFile(restoreMarkerPath(root));
    await requirePrivateFile(path.join(root, "setup-state.json"));
    await requirePrivateFile(database);
    const pair = await readSetupPair(root);
    if (!pair.secrets.ownerPasswordHash || !pair.configuration.owner.name?.trim()) {
      throw new Error("Only an already-claimed backup can be restored.");
    }
    if (
      await verifyAccountPassword(password, {
        salt: pair.secrets.ownerPasswordSalt,
        hash: pair.secrets.ownerPasswordHash,
      })
    ) {
      throw new Error("Choose a different owner password from the one already stored in the restored configuration.");
    }
    const fresh = await hashAccountPassword(password);
    const accounts = new AccountStore(database);
    try {
      if (accounts.credentials(pair.configuration.owner.name))
        throw new Error("The restored owner name conflicts with a managed account.");
      accounts.quarantineRestoredAccess();
      accounts.audit(
        {
          actor: null,
          target: OWNER_ID,
          action: "offline-backup-restore",
          correlation: randomUUID(),
          serverId: null,
          revision: null,
        },
        200,
      );
      const store = new SetupStore(root);
      store.configuration = pair.configuration;
      store.secrets = pair.secrets;
      await store.update(({ configuration, secrets }) => {
        configuration.arrIntegration.enabled = false;
        secrets.ownerPasswordHash = fresh.hash;
        secrets.ownerPasswordSalt = fresh.salt;
        secrets.ownerSessionSigningKey = randomBytes(32).toString("base64url");
        secrets.plexProfileEncryptionKey = randomBytes(32).toString("base64url");
        secrets.setupCodeHash = "";
        secrets.setupCodeSalt = "";
      });
    } finally {
      accounts.close();
    }
    // Commit both stores before removing the startup guard. A crash before this
    // point leaves the copy offline; repeating the cleanup cannot grant access.
    await syncDirectory(root);
    await unlink(restoreMarkerPath(root));
    await syncDirectory(root);
  } finally {
    release();
  }
}
