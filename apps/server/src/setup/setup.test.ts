import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupService } from "./service.js";
import { MediaServerReplacementRequired } from "./provider-identity.js";
import { SetupStore } from "./store.js";
import { config } from "../config.js";
import { verifyAccountPassword } from "./crypto.js";
import { AccountStore, OWNER_ID } from "./accounts.js";
import { recoverOwner, reviewOwnerRecovery } from "./recover-owner.js";
import { resetOwnerPassword } from "./reset-owner-password.js";
import { acquireConfigLease } from "./config-lease.js";
import { beginRestore, pendingRestore } from "./restore-guard.js";
import { finishRestore } from "./restore-access.js";
import { createApp } from "../app.js";
import { PREPARATION_ENGINE_REVISION, loadAlignedAudioReceipt } from "../receipts.js";

const roots: string[] = [];
const logger = { info: vi.fn(), warn: vi.fn() };

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "hearalong-setup-"));
  roots.push(root);
  return root;
}

function mockEmby(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      const value = url.endsWith("/System/Info")
        ? { ServerName: "Home Emby", Id: "fixture-emby-id" }
        : url.endsWith("/Users")
          ? [{ Id: "owner", Name: "Owner", Policy: { IsDisabled: false } }]
          : url.endsWith("/Sessions")
            ? [{ Id: "session", DeviceId: "apple", DeviceName: "Apple TV", Client: "Emby" }]
            : [{ Name: "Movies", Locations: ["/mnt/Movies"] }];
      return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
}

describe("persistent owner setup", () => {
  beforeEach(() => {
    vi.stubEnv("EMBY_URL", "");
    vi.stubEnv("EMBY_API_KEY", "");
    vi.stubEnv("EMBY_USER_ID", "");
    vi.stubEnv("HEARALONG_COMPANION_PATH_MAPPINGS", "");
    vi.stubEnv("HEARALONG_SETUP_CODE", "A864C517D3204B7998D53C6E25BA7F02");
    logger.info.mockClear();
    logger.warn.mockClear();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    while (roots.length > 0) {
      const root = roots.pop();
      if (root?.startsWith(tmpdir())) await rm(root, { recursive: true, force: true });
    }
  });

  it("delivers the code only in the private setup-code file, with expiration", async () => {
    const root = await temporaryRoot();
    const store = new SetupStore(root);
    await store.initialize(logger);

    const { configuration, secrets } = JSON.parse(await readFile(store.statePath, "utf8"));
    expect(configuration.schemaVersion).toBe(9);
    expect(configuration.arrIntegration).toMatchObject({ automaticRepair: false, replaceUnhealthyPrimary: false });
    const code = process.env.HEARALONG_SETUP_CODE;
    expect(JSON.stringify(secrets)).not.toContain(code);
    expect(JSON.stringify(logger.info.mock.calls)).not.toContain(code);
    expect((await readFile(path.join(root, "setup-code"), "utf8")).trim()).toBe(code);
    expect(secrets.setupCodeExpiresAt).toBeGreaterThan(Date.now());
  });

  it("does not create a first-run claim alongside existing account state", async () => {
    const root = await temporaryRoot();
    const db = new AccountStore(path.join(root, "accounts.sqlite"));
    db.close();
    await expect(new SetupStore(root).initialize(logger)).rejects.toThrow("offline");
    expect(logger.info).not.toHaveBeenCalled();
  });

  it("exports worker-readable policy without credentials or account data", async () => {
    const root = await temporaryRoot();
    const worker = await temporaryRoot();
    const filename = path.join(worker, "policy.json");
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", filename);
    const store = new SetupStore(root);
    await store.initialize(logger);
    store.secrets.embyApiKey = "fixture-key-must-stay-private";
    store.configuration.arrIntegration.enabled = true;
    store.configuration.setup.completed = true;
    store.configuration.mediaPaths = [{ embyPath: "/library/movies", containerPath: "/media/movies", readable: true }];
    store.applyRuntime();
    await store.publishWorkerPolicy();
    const payload = await readFile(filename, "utf8");
    expect(JSON.parse(payload)).toEqual({
      version: 2,
      revision: expect.any(String),
      preparation: { minimumConfidence: 0.9, processingDevice: "cpu", track: { language: "eng", kind: "description" } },
      arrIntegration: {
        ...store.configuration.arrIntegration,
        enabled: false,
        minimumConfidence: 0.9,
        receiptMappings: [{ canonicalRoot: "/library/movies", outputGroup: "movies" }],
      },
    });
    expect(payload).not.toContain("fixture-key-must-stay-private");
    await store.publishWorkerPolicy();
    expect(await readFile(filename, "utf8")).toBe(payload);
    await store.publishWorkerPolicy(true);
    expect(JSON.parse(await readFile(filename, "utf8")).arrIntegration.enabled).toBe(false);
    await store.publishWorkerPolicy();
    expect(JSON.parse(await readFile(filename, "utf8")).revision).not.toBe(JSON.parse(payload).revision);
    store.configuration.companionAudio.preparationTrack = { language: "spa", kind: "standard" };
    await store.publishWorkerPolicy();
    expect(JSON.parse(await readFile(filename, "utf8"))).toMatchObject({
      version: 2,
      preparation: { track: { language: "spa", kind: "standard" } },
    });
  });

  it("switches providers only with a new key and requires a fresh access and path review", async () => {
    const root = await temporaryRoot();
    const store = new SetupStore(root);
    await store.initialize(logger);
    store.configuration.emby = { url: "http://emby.test", serverName: "Emby" };
    store.configuration.access.userId = "old-profile";
    store.configuration.setup = {
      completed: true,
      currentStep: "review",
      completedSteps: ["security", "emby", "access", "media", "companion-audio", "review"],
    };
    store.secrets.embyApiKey = "old-api-key";
    const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(String(input));
      expect(new Headers(init?.headers).get("Authorization")).toContain('Token="new-api-key"');
      expect(new Headers(init?.headers).has("X-Emby-Token")).toBe(false);
      expect(pathname).toMatch(/^\/jellyfin\//);
      return Response.json(
        pathname.endsWith("/System/Info")
          ? { ServerName: "Fixture Jellyfin", ProductName: "Jellyfin Server", Id: "fixture-jellyfin-id" }
          : [],
      );
    });
    vi.stubGlobal("fetch", fetcher);
    const service = new SetupService(store);
    await expect(service.testEmby("http://jellyfin.test/jellyfin", "", "jellyfin")).rejects.toThrow("API key");
    expect(fetcher).not.toHaveBeenCalled();
    const replace = (confirmation?: string) =>
      service.emby("http://jellyfin.test/jellyfin", "new-api-key", "jellyfin", undefined, confirmation);
    const pending = await replace().catch((error: unknown) => error);
    if (!(pending instanceof MediaServerReplacementRequired)) throw new Error("Expected a replacement confirmation");
    expect(store.configuration.access.userId).toBe("old-profile");
    expect(store.secrets.embyApiKey).toBe("old-api-key");
    await replace(pending.confirmation);
    expect(store.configuration.setup).toMatchObject({
      completed: false,
      currentStep: "access",
      completedSteps: ["security", "emby", "companion-audio"],
    });
    expect(store.configuration.access.userId).toBe("");
    expect(config.mediaProvider).toBe("jellyfin");
    const tested = await service.testEmby("http://jellyfin.test/jellyfin", "", "jellyfin");
    expect(tested.serverIdentity).toMatch(/^[a-f0-9]{64}$/);
    expect(service.status(false).draft.emby).toEqual({
      provider: "jellyfin",
      url: "http://jellyfin.test/jellyfin",
      serverName: "Fixture Jellyfin",
      apiKeyConfigured: true,
      serverIdentity: tested.serverIdentity,
    });
    await expect(service.finish()).rejects.toThrow("Save all required settings before enabling playback.");
    expect(JSON.stringify(JSON.parse(await readFile(store.statePath, "utf8")).configuration)).not.toContain(
      "new-api-key",
    );
  });

  it("completes every phase and keeps credentials outside the public configuration object", async () => {
    const root = await temporaryRoot();
    const normal = await temporaryRoot();
    const described = await temporaryRoot();
    const store = new SetupStore(root);
    await store.initialize(logger);
    const service = new SetupService(store);
    mockEmby();

    await service.security("Owner", "correct horse battery staple");
    await service.emby("http://emby.test", "dedicated-api-key");
    await service.access({ userId: "owner", allowAllDevices: false, allowedDevices: ["apple"] });
    await service.library({ refreshIntervalMinutes: 60 });
    await service.mediaPaths([{ embyPath: "/mnt/Movies", containerPath: normal }]);
    await service.saveCompanionAudio({
      source: "separate-library",
      pathMappings: [{ normalPath: normal, companionPath: described }],
      processingDevice: "cpu",
      minimumConfidence: 0.9,
    });
    await service.finish();

    const pair = JSON.parse(await readFile(store.statePath, "utf8"));
    const configuration = JSON.stringify(pair.configuration);
    const secrets = JSON.stringify(pair.secrets);
    expect(store.configuration.setup.completed).toBe(true);
    expect(store.configuration.library).toEqual({ refreshIntervalMinutes: 60 });
    expect(store.configuration.setup.completedSteps).toEqual([
      "security",
      "emby",
      "access",
      "media",
      "companion-audio",
      "review",
    ]);
    expect(configuration).not.toContain("dedicated-api-key");
    expect(configuration).not.toContain("correct horse battery staple");
    expect(secrets).toContain("dedicated-api-key");
    expect(secrets).not.toContain("correct horse battery staple");
  });

  it("preserves an existing prepared track when a media-path save omits its output group", async () => {
    const root = await temporaryRoot();
    const library = await temporaryRoot();
    const prepared = await temporaryRoot();
    const serviceStore = new SetupStore(root);
    await serviceStore.initialize(logger);
    const service = new SetupService(serviceStore);
    vi.stubEnv("ALIGNED_AUDIO_ROOT", prepared);
    const mapping = { embyPath: "/provider/videos", containerPath: library };
    await service.mediaPaths([{ ...mapping, alignedAudioGroup: "Movies" }]);
    await expect(
      service.mediaPaths([mapping, { embyPath: "/provider/videos/", containerPath: prepared }]),
    ).rejects.toThrow("duplicate folder");
    await expect(
      service.mediaPaths([mapping, { embyPath: "/provider/films", containerPath: library + "/" }]),
    ).rejects.toThrow("duplicate folder");
    expect(serviceStore.configuration.mediaPaths).toHaveLength(1);
    const primary = path.join(library, "Fixture.mkv");
    const audio = Buffer.from("synthetic prepared audio");
    const digest = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
    const folder = path.join(prepared, "Movies");
    await mkdir(folder);
    await writeFile(primary, "synthetic primary");
    await writeFile(path.join(folder, "Fixture.mka"), audio);
    const primaryStat = await stat(primary, { bigint: true });
    await writeFile(
      path.join(folder, "Fixture.hearalong.json"),
      JSON.stringify({
        version: 1,
        state: "ready",
        sourcePath: "/provider/videos/Fixture.mkv",
        audioFile: "Fixture.mka",
        streamTitle: "English Audio Description",
        confidence: 0.98,
        adsyncRevision: PREPARATION_ENGINE_REVISION,
        sourceSha256: digest("synthetic primary"),
        adSourceSha256: digest("synthetic companion"),
        audioSha256: digest(audio),
        generatedAt: new Date().toISOString(),
        sourceSize: String(primaryStat.size),
        sourceMtimeNs: String(primaryStat.mtimeNs),
      }),
    );
    const resolve = () => loadAlignedAudioReceipt(primary, prepared, 0.9, serviceStore.configuration.mediaPaths);
    expect((await resolve()).status).toBe("ready");
    await service.mediaPaths([mapping]);
    expect(serviceStore.configuration.mediaPaths[0]?.alignedAudioGroup).toBe("Movies");
    expect((await resolve()).status).toBe("ready");
    expect(service.status(false).draft.companionAudio.preparedAudioPath).toBe(prepared);
    expect(service.status(true).draft.companionAudio.preparedAudioPath).toBeUndefined();
    await expect(service.mediaPaths([{ ...mapping, alignedAudioGroup: "../wrong" }])).rejects.toThrow(
      "single directory name",
    );
    expect((await resolve()).status).toBe("ready");
    await service.mediaPaths([{ ...mapping, alignedAudioGroup: "" }]);
    expect(serviceStore.configuration.mediaPaths[0]?.alignedAudioGroup).toBeUndefined();
  });

  it("fails closed on missing, malformed, or rolled-back owner state; offline recovery invalidates sessions", async () => {
    const root = await temporaryRoot();
    const backup = await temporaryRoot();
    const store = new SetupStore(root);
    await store.initialize(logger);
    const service = new SetupService(store);
    await service.security("Saved owner", "older-owner-password");
    await copyFile(store.statePath, path.join(backup, "setup-state.json"));
    await service.security("Saved owner", "newer-owner-password");
    const latest = await readFile(store.statePath, "utf8");
    const older = JSON.parse(await readFile(path.join(backup, "setup-state.json"), "utf8"));
    logger.info.mockClear();
    await rm(store.statePath);
    await expect(new SetupStore(root).initialize(logger)).rejects.toThrow("offline");
    await writeFile(store.statePath, "not json");
    await expect(new SetupStore(root).initialize(logger)).rejects.toThrow("offline");
    await writeFile(store.statePath, JSON.stringify({ ...JSON.parse(latest), secrets: older.secrets }));
    await expect(new SetupStore(root).initialize(logger)).rejects.toThrow("offline");
    expect(logger.info).not.toHaveBeenCalled();
    const db = new AccountStore(path.join(root, "accounts.sqlite"));
    const token = db.issueSession(OWNER_ID, Date.now() + 60_000);
    db.close();
    await recoverOwner(root, backup, "fresh-recovered-password");
    const recovered = new SetupStore(root);
    await recovered.initialize(logger);
    const digest = { hash: recovered.secrets.ownerPasswordHash, salt: recovered.secrets.ownerPasswordSalt };
    expect(await verifyAccountPassword("older-owner-password", digest)).toBe(false);
    expect(await verifyAccountPassword("fresh-recovered-password", digest)).toBe(true);
    expect(recovered.secrets.setupCodeHash).toBe("");
    const reopened = new AccountStore(path.join(root, "accounts.sqlite"));
    expect(reopened.session(token)).toBeNull();
    reopened.close();
  });

  it("leaves account state untouched while leased and allows an interrupted backup recovery to be retried", async () => {
    const root = await temporaryRoot();
    const backup = await temporaryRoot();
    const store = new SetupStore(root);
    await store.initialize(logger);
    await new SetupService(store).security("Fixture owner", "original-fixture-password");
    await copyFile(store.statePath, path.join(backup, "setup-state.json"));
    const original = await readFile(store.statePath, "utf8");
    const accounts = new AccountStore(path.join(root, "accounts.sqlite"));
    const token = accounts.issueSession(OWNER_ID, Date.now() + 600_000);
    const release = acquireConfigLease(root);
    try {
      await expect(recoverOwner(root, backup, "recovered-fixture-password")).rejects.toThrow(/volume is in use/);
      expect(await readFile(store.statePath, "utf8")).toBe(original);
      expect(accounts.session(token)).not.toBeNull();
    } finally {
      release();
      accounts.close();
    }

    const blocker = path.join(root, "policy-blocker");
    await writeFile(blocker, "fixture");
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", path.join(blocker, "policy.json"));
    await expect(recoverOwner(root, backup, "recovered-fixture-password")).rejects.toThrow();
    expect(await readFile(store.statePath, "utf8")).toBe(original);
    expect(reviewOwnerRecovery(root)).toMatchObject({ activeSessions: 0 });
    await rm(blocker);
    await recoverOwner(root, backup, "recovered-fixture-password");
    const reopened = new SetupStore(root);
    await reopened.initialize(logger);
    expect(
      await verifyAccountPassword("recovered-fixture-password", {
        hash: reopened.secrets.ownerPasswordHash,
        salt: reopened.secrets.ownerPasswordSalt,
      }),
    ).toBe(true);
    expect(reviewOwnerRecovery(root)).toMatchObject({ activeSessions: 0 });
  });

  it("does not create a database on review or upgrade an unsupported database", async () => {
    const root = await temporaryRoot();
    expect(reviewOwnerRecovery(root)).toMatchObject({ accountDatabase: "absent", activeSessions: 0 });
    expect(await readdir(root)).toEqual([]);
    const filename = path.join(root, "accounts.sqlite");
    await writeFile(filename, "unsupported fixture", { mode: 0o600 });
    expect(() => reviewOwnerRecovery(root)).toThrow(/without migration/);
    expect(await readFile(filename, "utf8")).toBe("unsupported fixture");
  });

  it("keeps a whole-volume restore offline until stale access is durably quarantined", async () => {
    const source = await temporaryRoot();
    const archive = await temporaryRoot();
    const restored = await temporaryRoot();
    const store = new SetupStore(source);
    await store.initialize(logger);
    await new SetupService(store).security("Restored owner", "archived-owner-test-password");
    const database = (root: string) => path.join(root, "accounts.sqlite");
    const accounts = new AccountStore(database(source));
    const digest = { salt: store.secrets.ownerPasswordSalt, hash: store.secrets.ownerPasswordHash };
    const admin = accounts.create(
      "Delegated admin",
      "admin",
      { embyUserId: null, embyDeviceId: null, grantSource: null },
      digest,
    );
    const listener = accounts.create(
      "Shared listener",
      "listener",
      { embyUserId: null, embyDeviceId: "device", grantSource: "fixture-server" },
      digest,
    );
    const cookie = accounts.issueSession(listener.id, Date.now() + 60_000, true);
    const ownerCookie = accounts.issueSession(OWNER_ID, Date.now() + 60_000, true);
    accounts.close();
    await copyFile(store.statePath, path.join(archive, "setup-state.json"));
    await copyFile(database(source), database(archive));
    const current = new AccountStore(database(source));
    current.revokeEverySession();
    current.setEnabled(admin.id, false);
    current.revokeMediaGrant(listener.id, "fixture-server");
    current.close();

    await expect(beginRestore(source)).rejects.toThrow("empty configuration volume");
    await beginRestore(restored);
    for (const name of ["setup-state.json", "accounts.sqlite"])
      await copyFile(path.join(archive, name), path.join(restored, name));
    vi.stubEnv("HEARALONG_CONFIG_DIR", restored);
    await expect(createApp()).rejects.toThrow("Backup restore is pending");
    expect(reviewOwnerRecovery(restored)).toMatchObject({
      activeSessions: 2,
      grants: [{ username: "Shared listener", device: "device" }],
    });
    await expect(finishRestore(restored, "archived-owner-test-password")).rejects.toThrow("different owner password");

    const interrupted = vi
      .spyOn(SetupStore.prototype, "update")
      .mockRejectedValueOnce(new Error("interrupted fixture write"));
    try {
      await expect(finishRestore(restored, "fresh-restore-test-password")).rejects.toThrow("interrupted fixture write");
    } finally {
      interrupted.mockRestore();
    }
    expect(await pendingRestore(restored)).toBe(true);
    await expect(createApp()).rejects.toThrow("Backup restore is pending");
    await finishRestore(restored, "fresh-restore-test-password");
    expect(await pendingRestore(restored)).toBe(false);

    const fresh = new SetupStore(restored);
    await fresh.initialize(logger);
    expect(
      await verifyAccountPassword("fresh-restore-test-password", {
        salt: fresh.secrets.ownerPasswordSalt,
        hash: fresh.secrets.ownerPasswordHash,
      }),
    ).toBe(true);
    expect(fresh.secrets.ownerSessionSigningKey).not.toBe(store.secrets.ownerSessionSigningKey);
    const reopened = new AccountStore(database(restored));
    try {
      expect(reopened.session(cookie)).toBeNull();
      expect(reopened.session(ownerCookie)).toBeNull();
      expect(reopened.account(admin.id)?.enabled).toBe(false);
      expect(reopened.account(listener.id)?.enabled).toBe(false);
      expect(
        await verifyAccountPassword("archived-owner-test-password", reopened.credentials(listener.username)!.digest),
      ).toBe(false);
      reopened.changeManagedAccount(listener.id, { digest, enabled: true });
      expect(reopened.forMediaServer(reopened.account(listener.id)!, "fixture-server").embyDeviceId).toBeNull();
    } finally {
      reopened.close();
    }
  });

  it("does not leak a denied candidate into memory, the next save or a restart", async () => {
    const root = await temporaryRoot();
    const store = new SetupStore(root);
    await store.initialize(logger);
    const before = await readFile(store.statePath, "utf8");
    const guard = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {
        throw new Error("Lost authorization at commit");
      });
    await expect(
      new SetupService(store).security("Uncommitted owner", "generated-fixture-value", guard),
    ).rejects.toThrow("Lost authorization");
    expect(store.configuration.owner.name).not.toBe("Uncommitted owner");
    expect(await readFile(store.statePath, "utf8")).toBe(before);
    await new SetupService(store).library({ refreshIntervalMinutes: 60 });
    const reopened = new SetupStore(root);
    await reopened.initialize(logger);
    expect(reopened.configuration.owner.name).not.toBe("Uncommitted owner");
    expect(reopened.configuration.library.refreshIntervalMinutes).toBe(60);
  });

  it("resets only the owner using intact state, preserves active settings, and refuses a running app", async () => {
    const root = await temporaryRoot();
    const store = new SetupStore(root);
    await store.initialize(logger);
    const unclaimed = await readFile(store.statePath, "utf8");
    await expect(resetOwnerPassword(root, "fresh-fixture-password")).rejects.toThrow("claimed");
    expect(await readFile(store.statePath, "utf8")).toBe(unclaimed);
    await new SetupService(store).security("Active owner", "previous-fixture-password");
    await store.update(({ configuration, secrets }) => {
      configuration.library.refreshIntervalMinutes = 60;
      configuration.emby.url = "https://fixture.test";
      secrets.embyApiKey = "current-fixture-key";
      configuration.arrIntegration.automaticRepair = true;
    });
    const databasePath = path.join(root, "accounts.sqlite");
    const db = new AccountStore(databasePath);
    const profile = db.create(
      "Fixture listener",
      "listener",
      { embyUserId: "listener", embyDeviceId: null, grantSource: "fixture-profile" },
      { salt: store.secrets.ownerPasswordSalt, hash: store.secrets.ownerPasswordHash },
    );
    const expiry = Date.now() + 60_000;
    const owner = db.issueSession("owner:formerly-valid", expiry);
    const listener = db.issueSession(profile.id, expiry);
    db.close();
    const before = JSON.parse(await readFile(store.statePath, "utf8"));
    const stop = acquireConfigLease(root);
    try {
      await expect(resetOwnerPassword(root, "fresh-fixture-password")).rejects.toThrow("volume is in use");
    } finally {
      stop();
    }
    expect(JSON.parse(await readFile(store.statePath, "utf8"))).toEqual(before);
    await resetOwnerPassword(root, "fresh-fixture-password");
    const after = JSON.parse(await readFile(store.statePath, "utf8"));
    expect({ ...after.configuration, generation: before.configuration.generation }).toEqual(before.configuration);
    const {
      ownerPasswordHash,
      ownerPasswordSalt,
      ownerSessionSigningKey,
      generation: _generation,
      ...unchanged
    } = after.secrets;
    expect({
      ...unchanged,
      generation: before.secrets.generation,
      ownerPasswordHash: before.secrets.ownerPasswordHash,
      ownerPasswordSalt: before.secrets.ownerPasswordSalt,
      ownerSessionSigningKey: before.secrets.ownerSessionSigningKey,
    }).toEqual(before.secrets);
    expect(ownerSessionSigningKey).not.toBe(before.secrets.ownerSessionSigningKey);
    expect(
      await verifyAccountPassword("previous-fixture-password", { hash: ownerPasswordHash, salt: ownerPasswordSalt }),
    ).toBe(false);
    expect(
      await verifyAccountPassword("fresh-fixture-password", { hash: ownerPasswordHash, salt: ownerPasswordSalt }),
    ).toBe(true);
    const reopened = new AccountStore(databasePath);
    try {
      expect(reopened.session(owner)).toBeNull();
      expect(reopened.session(listener)?.accountId).toBe(profile.id);
      expect(reopened.forMediaServer(profile, "fixture-profile").embyUserId).toBe("listener");
      expect(reopened.recentSecurityEvents()).toMatchObject([{ action: "offline-owner-reset", target: OWNER_ID }]);
    } finally {
      reopened.close();
    }
  });

  it("refuses pre-release setup state without rewriting it", async () => {
    const root = await temporaryRoot();
    const store = new SetupStore(root);
    const state = JSON.stringify({ configuration: { schemaVersion: 8 }, secrets: { schemaVersion: 8 } });
    await writeFile(store.statePath, state);
    await expect(store.initialize(logger)).rejects.toThrow("offline");
    expect(await readFile(store.statePath, "utf8")).toBe(state);
  });

  it("does not import old split setup files or create a replacement owner", async () => {
    const root = await temporaryRoot();
    const filenames = ["config.json", "secrets.json"];
    for (const name of filenames) await writeFile(path.join(root, name), '{"schemaVersion":2}');
    const store = new SetupStore(root);
    await expect(store.initialize(logger)).rejects.toThrow("offline");
    await expect(readFile(store.statePath)).rejects.toMatchObject({ code: "ENOENT" });
    for (const name of filenames) expect(await readFile(path.join(root, name), "utf8")).toBe('{"schemaVersion":2}');
  });

  it("adopts audio path pairs while bootstrapping an environment-based install", async () => {
    const root = await temporaryRoot();
    vi.stubEnv("EMBY_URL", "http://emby");
    vi.stubEnv("EMBY_API_KEY", "key");
    vi.stubEnv("EMBY_USER_ID", "user");
    vi.stubEnv(
      "HEARALONG_COMPANION_PATH_MAPPINGS",
      JSON.stringify([
        { normalPath: "/media/movies", companionPath: "/media/movies-ad" },
        { normalPath: "/media/tv", companionPath: "/media/tv-ad" },
      ]),
    );

    const store = new SetupStore(root);
    await store.initialize(logger);

    expect(store.configuration.companionAudio.pathMappings).toEqual([
      { normalPath: "/media/movies", companionPath: "/media/movies-ad", readable: true },
      { normalPath: "/media/tv", companionPath: "/media/tv-ad", readable: true },
    ]);
  });
});
