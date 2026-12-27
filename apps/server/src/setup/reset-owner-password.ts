import { randomBytes, randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { AccountStore, OWNER_ID } from "./accounts.js";
import { acquireConfigLease } from "./config-lease.js";
import { hashAccountPassword } from "./crypto.js";
import { readSetupPair, SetupStore } from "./store.js";
import { pendingRestore } from "./restore-guard.js";

async function requirePrivateFile(filename: string) {
  const info = await lstat(filename);
  if (!info.isFile() || info.nlink !== 1 || (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))) {
    throw new Error("The active installation must have private, application-owned configuration and account files.");
  }
}

async function claimedPair(root: string) {
  await requirePrivateFile(path.join(root, "setup-state.json"));
  const pair = await readSetupPair(root);
  if (
    !/^[a-f0-9]{128}$/i.test(pair.secrets.ownerPasswordHash) ||
    !/^(?:scrypt-v2:)?[a-f0-9]{32}$/i.test(pair.secrets.ownerPasswordSalt) ||
    !pair.configuration.owner?.name?.trim() ||
    typeof pair.configuration.setup?.completed !== "boolean"
  ) {
    throw new Error("Password-only reset requires an intact, claimed installation.");
  }
  return pair;
}

export async function resetOwnerPassword(root: string, password: string): Promise<void> {
  if (password.trim().length < 12 || password.length > 1024)
    throw new Error("Supply a fresh owner password of 12 to 1024 characters.");
  root = path.resolve(root);
  await claimedPair(root);
  const accountPath = path.join(root, "accounts.sqlite");
  await requirePrivateFile(accountPath);
  const release = acquireConfigLease(root);
  try {
    if (await pendingRestore(root)) throw new Error("Finish the guarded backup restore with --finish-restore.");
    const pair = await claimedPair(root);
    const accounts = new AccountStore(accountPath);
    try {
      if (accounts.credentials(pair.configuration.owner.name))
        throw new Error("The owner name conflicts with a managed account. Use backup recovery.");
      const digest = await hashAccountPassword(password);
      const store = new SetupStore(root);
      store.configuration = pair.configuration;
      store.secrets = pair.secrets;
      await store.update(({ secrets }) => {
        secrets.ownerPasswordHash = digest.hash;
        secrets.ownerPasswordSalt = digest.salt;
        secrets.ownerSessionSigningKey = randomBytes(32).toString("base64url");
      });
      accounts.revokeOwnershipSessions();
      accounts.audit(
        {
          actor: null,
          target: OWNER_ID,
          action: "offline-owner-reset",
          correlation: randomUUID(),
          serverId: null,
          revision: null,
        },
        200,
      );
    } finally {
      accounts.close();
    }
  } finally {
    release();
  }
}
