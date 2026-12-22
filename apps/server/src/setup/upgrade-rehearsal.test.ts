import { createHash, randomBytes } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import previous from "../../../../test/fixtures/upgrade-1.1.json" with { type: "json" };
import { config } from "../config.js";
import { embyConnection, verifyProviderIdentity } from "../emby-connection.js";
import { withMediaServer } from "../media-server-scope.js";
import { openPrivateDatabase } from "../private-database.js";
import { emby, primaryKey, providerFixture, secondaryKey } from "../provider-test-support.js";
import { AccountStore } from "./accounts.js";
import { MediaServerRemovals } from "./media-server-removal.js";
import { hashSecret } from "./password-test-support.js";
import { MediaServerReplacementRequired } from "./provider-identity.js";
import { finishRestore } from "./restore-access.js";
import { beginRestore, pendingRestore } from "./restore-guard.js";
import { SetupService } from "./service.js";
import { SetupStore } from "./store.js";

const secondary = previous.configuration.mediaServers[0]!;
const mapping = {
  normalPath: "/media",
  canonicalPath: "/fixture",
  companionPath: "/companion",
  companionCanonicalPath: "/alternate",
  overlayPath: "/overlay",
  outputGroup: "Media",
  mediaType: "movie",
};
const secret = () => randomBytes(32).toString("base64url");
let root: string;
let policyFile: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hearalong-upgrade-"));
  policyFile = join(root, "worker-policy.json");
  vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", policyFile);
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", undefined);
  vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", undefined);
  vi.stubEnv("HEARALONG_PREPARATION_MAPPINGS", JSON.stringify([mapping]));
  vi.stubGlobal("fetch", providerFixture);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  new SetupStore(root).applyRuntime();
  await rm(root, { recursive: true, force: true });
});

// Freeze the relevant 1.1 tables and grant-source digests independently of today's schema and ID helpers.
async function seedBackup(directory: string) {
  const owner = hashSecret(secret());
  const listener = hashSecret(secret());
  const session = secret();
  const secrets = {
    schemaVersion: 9,
    generation: previous.configuration.generation,
    ownerPasswordSalt: owner.salt,
    ownerPasswordHash: owner.hash,
    ownerSessionSigningKey: secret(),
    plexProfileEncryptionKey: secret(),
    setupCodeSalt: "",
    setupCodeHash: "",
    embyApiKey: primaryKey,
    mediaServerKeys: { [secondary.id]: secondaryKey },
  };
  const state = JSON.stringify({ configuration: previous.configuration, secrets });
  await mkdir(directory, { mode: 0o700 });
  await writeFile(join(directory, "setup-state.json"), state, { mode: 0o600 });
  await writeFile(policyFile, JSON.stringify(previous.workerPolicy), { mode: 0o640 });
  const db = openPrivateDatabase(join(directory, "accounts.sqlite"));
  try {
    db.exec(`
      CREATE TABLE accounts (
        id TEXT PRIMARY KEY, username TEXT NOT NULL, login TEXT UNIQUE NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','listener')), enabled INTEGER NOT NULL DEFAULT 1,
        emby_user_id TEXT, emby_device_id TEXT, grant_source TEXT, salt TEXT NOT NULL, hash TEXT NOT NULL,
        language TEXT NOT NULL DEFAULT 'eng', behavior TEXT NOT NULL DEFAULT 'always', temporary_expires INTEGER
      );
      CREATE TABLE account_sessions (
        hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, expires INTEGER NOT NULL, remembered INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE account_media_grants (
        account_id TEXT NOT NULL, source TEXT NOT NULL, user_id TEXT, device_id TEXT, plex_profile TEXT,
        PRIMARY KEY(account_id, source)
      );
    `);
    db.prepare(
      "INSERT INTO accounts(id,username,login,role,salt,hash,language) VALUES('l','Listener','listener','listener',?,?,'spa')",
    ).run(listener.salt, listener.hash);
    db.prepare("INSERT INTO account_sessions VALUES(?, 'l', ?, 1)").run(
      createHash("sha256").update(session).digest("hex"),
      Date.now() + 600_000,
    );
    const grant = db.prepare("INSERT INTO account_media_grants VALUES('l',?,?,?,NULL)");
    for (const row of previous.grants) grant.run(row.source, row.user, row.device);
  } finally {
    db.close();
  }
  return { session, state, signingKey: secrets.ownerSessionSigningKey };
}

async function boot(directory: string) {
  const store = new SetupStore(directory);
  await store.initialize({ info() {}, warn() {} });
  expect(store.workerPolicyPending).toBe(false);
  return store;
}

async function inspectStart(directory: string, token: string, restoring = false) {
  const store = await boot(directory);
  const primary = embyConnection();
  const additional = withMediaServer(store, secondary.id, () => {
    expect(config.allowedPlaybackDevices).toBeNull();
    expect(config.mediaPathMappings).toEqual(secondary.mediaPaths);
    return embyConnection();
  });
  expect(config.allowedPlaybackDevices).toEqual(new Set(["same-device"]));
  expect(config.mediaPathMappings).toEqual(previous.configuration.mediaPaths);
  expect(store.configuration.library).toEqual(previous.configuration.library);
  const accounts = new AccountStore(join(directory, "accounts.sqlite"));
  try {
    const listener = accounts.account("l")!;
    expect(listener.enabled).toBe(!restoring);
    expect(accounts.preferences("l").primaryLanguage).toBe("spa");
    expect(accounts.session(token)?.accountId).toBe(restoring ? undefined : "l");
    for (const [index, connection] of [primary, additional].entries()) {
      await verifyProviderIdentity(connection);
      expect(connection.profileId).toBe("same-profile");
      const archived = previous.grants[index]!;
      expect(connection.grantSource).toBe(archived.source);
      expect(accounts.forMediaServer(listener, connection.grantSource)).toMatchObject({
        grantSource: restoring ? null : archived.source,
        embyUserId: restoring ? null : archived.user,
        embyDeviceId: restoring ? null : archived.device,
      });
    }
  } finally {
    accounts.close();
  }
  return store;
}

it("upgrades a 1.1 installation twice and safely restores its matching pre-upgrade backup", async () => {
  const directory = join(root, "upgrade");
  const archive = await seedBackup(directory);
  const restore = join(root, "restore");
  await mkdir(restore, { mode: 0o700 });
  await beginRestore(restore);
  for (const file of ["setup-state.json", "accounts.sqlite"])
    await copyFile(join(directory, file), join(restore, file));
  const first = await inspectStart(directory, archive.session);
  const policy = await readFile(policyFile, "utf8");
  expect(JSON.parse(policy)).toEqual({
    ...previous.workerPolicy,
    revision: expect.not.stringMatching(previous.workerPolicy.revision),
    preparation: { ...previous.workerPolicy.preparation, mappings: [mapping] },
  });
  await inspectStart(directory, archive.session);
  expect(await readFile(policyFile, "utf8")).toBe(policy);
  expect(await readFile(first.statePath, "utf8")).toBe(archive.state);
  expect(await pendingRestore(restore)).toBe(true);
  await finishRestore(restore, secret());
  expect(await pendingRestore(restore)).toBe(false);
  const restored = await inspectStart(restore, archive.session, true);
  expect(restored.secrets.ownerSessionSigningKey).not.toBe(archive.signingKey);
  expect(await readFile(policyFile, "utf8")).toBe(policy);
});

it("warns before resetting an environment-provisioned Emby connection with no saved identity", async () => {
  vi.stubEnv("EMBY_URL", emby);
  vi.stubEnv("EMBY_API_KEY", primaryKey);
  vi.stubEnv("EMBY_USER_ID", "same-profile");
  vi.stubEnv("HEARALONG_SETUP_CODE", undefined);
  const directory = join(root, "environment");
  const first = await boot(directory);
  await new SetupService(first).security("Owner", secret());
  await first.update(({ configuration }) => {
    configuration.mediaPaths = [{ embyPath: "/fixture", containerPath: "/media", readable: true }];
  });
  const store = await boot(directory);
  const prior = await readFile(store.statePath, "utf8");
  const service = new SetupService(store);
  await expect(service.emby(emby, "")).rejects.toThrow(/No verified server ID.*dedicated API key/);
  await service.testEmby(emby, primaryKey);
  const challenge = await service.emby(emby, primaryKey).catch((error: unknown) => error);
  expect(challenge).toBeInstanceOf(MediaServerReplacementRequired);
  if (!(challenge instanceof MediaServerReplacementRequired)) throw new Error("Expected a replacement warning.");
  expect(challenge.message).toMatch(/cannot tell whether.*removes listener access.*profile.*devices.*folder mappings/);
  expect(challenge.message).not.toContain("has changed");
  expect(await readFile(store.statePath, "utf8")).toBe(prior);
  expect(config.embyUserId).toBe("same-profile");
  await service.emby(emby, primaryKey, "emby", undefined, challenge.confirmation);
  const accounts = new AccountStore(join(directory, "accounts.sqlite"));
  try {
    await new MediaServerRemovals(store, accounts).finishPending();
  } finally {
    accounts.close();
  }
  const verified = await boot(directory);
  expect(verified.configuration.emby.serverId).toBe("Emby-identity");
  expect(config.embyUserId).toBe("");
  expect(config.setupComplete).toBe(false);
  expect(config.mediaPathMappings).toEqual([]);
});
