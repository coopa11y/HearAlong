import Fastify, { type FastifyInstance } from "fastify";
import { mkdir, mkdtemp, readdir, readFile, readlink, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPersistentRuntime } from "./config.js";
import { embyConnection } from "./emby-connection.js";
import { registerMediaServerScope, withMediaServer } from "./media-server-scope.js";
import { localMediaPath, overlayPathFor } from "./media.js";
import { registerPlaybackRoutes } from "./playback-routes.js";
import { registerLibraryRoutes } from "./library-routes.js";
import { LibraryCatalogs } from "./library-catalogs.js";
import { AccountStore } from "./setup/accounts.js";
import { registerAccessPolicy, registerAccountRoutes } from "./setup/account-routes.js";
import { SetupAuth } from "./setup/auth.js";
import { hashSecret } from "./setup/password-test-support.js";
import { registerSetupRoutes } from "./setup/routes.js";
import { readSetupPair, SetupStore } from "./setup/store.js";
import { registerSecurityAudit } from "./setup/security-audit.js";
import { openPrivateDatabase } from "./private-database.js";

const emby = "https://emby.fixture";
const jellyfin = "https://jellyfin.fixture";
const plex = "https://plex.fixture";
const loginPassword = randomBytes(20).toString("hex");
const primaryKey = "fixture-emby-only";
const secondaryKey = "fixture-jellyfin-only";
const plexKey = "fixture-plex-only";

function plexFixture(url: URL, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  expect(headers.get("X-Plex-Token")).toBe(plexKey);
  expect(headers.get("X-Emby-Token")).toBeNull();
  const reply = (data: object) => Response.json({ MediaContainer: data });
  const movie = { ratingKey: "42", type: "movie", title: "Plex fixture movie", duration: 60_000,
    Media: [{ id: 5, Part: [{ id: 6, file: "/fixture/plex.mkv",
      Stream: [{ id: 7, index: 0, streamType: 2, languageCode: "eng" }] }] }] };
  switch (url.pathname) {
    case "/": return reply({ machineIdentifier: "Plex-identity", friendlyName: "Plex fixture" });
    case "/library/sections": return reply({ Directory: [{ key: "1", type: "movie", title: "Movies", Location: [{ path: "/fixture" }] }] });
    case "/library/sections/1/all": return reply({ size: 1, offset: 0, totalSize: 1, Metadata: [movie] });
    case "/status/sessions": return reply({ size: 1, Metadata: [{ ...movie, viewOffset: 750, Session: { id: "same-session" },
      Player: { machineIdentifier: "same-device", state: "playing" } }] });
    case "/clients": return reply({ size: 0 });
    default: throw Error("Unexpected Plex fixture request " + url.pathname);
  }
}

function providerFixture(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(String(input));
  if (url.origin === plex) return plexFixture(url, init);
  const secondary = url.origin === jellyfin;
  expect(url.origin).toBe(secondary ? jellyfin : emby);
  const headers = new Headers(init?.headers);
  if (secondary) {
    expect(headers.get("Authorization")).toContain(secondaryKey);
    expect(headers.has("X-Emby-Token")).toBe(false);
  } else {
    expect(headers.get("X-Emby-Token")).toBe(primaryKey);
    expect(headers.has("Authorization")).toBe(false);
  }
  const label = secondary ? "Jellyfin" : "Emby";
  const profile = { Id: "same-profile", Name: "Shared spelling", Policy: {} };
  const item = { Id: "same-item", Name: label + " fixture movie", Type: "Movie", Path: "/fixture/not-present.mkv",
    MediaSources: [{ Id: "same-media-source", Path: "/fixture/not-present.mkv", MediaStreams: [{ Type: "Audio", Language: "eng", Index: 0 }] }] };
  if (url.pathname.endsWith("/System/Info")) return Response.json({ Id: label + "-identity", ServerName: label + " fixture", ProductName: label });
  if (url.pathname.endsWith("/Users")) return Response.json([profile]);
  if (url.pathname.endsWith("/Users/same-profile")) return Response.json(profile);
  if (url.pathname.endsWith("/Library/VirtualFolders")) return Response.json([{ Name: "Movies", Locations: ["/fixture"] }]);
  if (url.pathname.endsWith("/Sessions")) return Response.json([{
    Id: "same-session", UserId: profile.Id, DeviceId: "same-device", DeviceName: label + " TV", NowPlayingItem: item,
    PlayState: { MediaSourceId: "same-media-source" }, SupportsRemoteControl: true,
  }]);
  if (url.pathname.includes("/Sessions/same-session/Playing/")) return new Response(null, { status: 204 });
  if (url.pathname.endsWith("/Items")) return Response.json({ Items: [item], TotalRecordCount: 1 });
  throw new Error("Unexpected provider request: " + url.pathname);
}

describe("concurrent media servers", () => {
  let root: string;
  let app: FastifyInstance;
  let store: SetupStore;
  let accounts: AccountStore;
  let catalogs: LibraryCatalogs;
  let owner: string;
  const database = () => path.join(root, "accounts.sqlite");

  async function signIn(username: string) {
    const result = await app.inject({ method: "POST", url: "/api/setup/login", payload: { username, password: loginPassword } });
    expect(result.statusCode).toBe(204);
    return String(result.headers["set-cookie"]).split(";")[0]!;
  }

  async function startServer() {
    catalogs = new LibraryCatalogs(store, () => { throw new Error("Fixture catalog refresh failed"); });
    const auth = new SetupAuth(store, accounts);
    app = Fastify();
    registerSecurityAudit(app, auth);
    registerMediaServerScope(app, store);
    registerAccessPolicy(app, auth);
    registerSetupRoutes(app, store, auth, { onFinished: () => catalogs.refreshCurrent(),
      onSourcesChanged: () => { void catalogs.refreshDue(true); }, retireCatalog: id => catalogs.retire(id) });
    registerAccountRoutes(app, store, auth);
    registerPlaybackRoutes(app, auth);
    registerLibraryRoutes(app, () => catalogs.current(), auth);
    owner = await signIn("Owner");
  }

  async function restart() {
    await app.close();
    await catalogs.shutdown();
    accounts.close();
    store = new SetupStore(root);
    await store.initialize({ info() {}, warn() {} });
    accounts = new AccountStore(database(), () => store.secrets.plexProfileEncryptionKey);
    await startServer();
  }

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), "hearalong-multiserver-"));
    store = new SetupStore(root);
    store.configuration.setup.completed = true;
    store.configuration.setup.completedSteps = ["security", "emby", "access", "media", "companion-audio", "review"];
    store.configuration.owner.name = "Owner";
    store.configuration.emby = { provider: "emby", url: emby, serverName: "Emby fixture", serverId: "Emby-identity" };
    store.configuration.access.userId = "same-profile";
    store.secrets.embyApiKey = primaryKey;
    const digest = hashSecret(loginPassword);
    store.secrets.ownerPasswordSalt = digest.salt;
    store.secrets.ownerPasswordHash = digest.hash;
    store.secrets.ownerSessionSigningKey = randomBytes(32).toString("hex");
    store.secrets.plexProfileEncryptionKey = randomBytes(32).toString("base64url");
    store.applyRuntime();
    const primary = embyConnection();
    accounts = new AccountStore(database(), () => store.secrets.plexProfileEncryptionKey);
    accounts.create("Listener", "listener", { embyUserId: "same-profile", embyDeviceId: null, grantSource: primary.grantSource }, digest);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => providerFixture(input, init)));
    await startServer();
  });

  afterEach(async () => {
    await app.close();
    await catalogs.shutdown();
    accounts.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    applyPersistentRuntime({ setupComplete: false, embyUrl: "", embyApiKey: "", embyUserId: "", mediaServerId: "" });
    await rm(root, { recursive: true, force: true });
  });

  it("records accepted and rejected Arr cancellations using only the safe revision", async () => {
    const intake = path.join(root, "intake");
    await mkdir(intake);
    vi.stubEnv("HEARALONG_ARR_SETTINGS_DIR", intake);
    const revision = randomUUID();
    await writeFile(path.join(intake, "pending.json"), JSON.stringify({ revision, credentials: "not-a-real-key" }));
    const request = { method: "DELETE" as const, url: `/api/setup/arr-connections/${revision}`, headers: { cookie: owner } };
    expect((await app.inject(request)).statusCode).toBe(204);
    expect((await app.inject(request)).statusCode).toBe(409);
    const audit = accounts.recentSecurityEvents().slice(0, 2);
    expect(audit).toMatchObject([
      { action: "cancel-arr-connections", revision, status: 409 },
      { action: "cancel-arr-connections", revision, status: 204 },
    ]);
    expect(JSON.stringify(audit)).not.toContain("not-a-real-key");
  });

  async function addSecond() {
    const headers = { cookie: owner };
    const response = await app.inject({ method: "POST", url: "/api/setup/media-server", headers,
      payload: { url: jellyfin, provider: "jellyfin", apiKey: secondaryKey, add: true } });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain(secondaryKey);
    const { id } = response.json().status.mediaServers.find((row: { provider: string }) => row.provider === "jellyfin");
    return `?server=${id}`;
  }

  async function configureServer(server: string) {
    const headers = { cookie: owner };
    const profile = await app.inject({ method: "POST", url: "/api/setup/access" + server, headers,
      payload: { userId: "same-profile", allowAllDevices: true } });
    expect(profile.statusCode, profile.body).toBe(200);
    const media = await app.inject({ method: "POST", url: "/api/setup/media" + server, headers,
      payload: { mappings: [{ embyPath: "/fixture", containerPath: root }] } });
    expect(media.statusCode, media.body).toBe(200);
  }

  it("uses one effective override for admin status, media lookup and worker receipts without masking additional servers", async () => {
    const query = await addSecond();
    const id = store.configuration.mediaServers![0]!.id;
    const policy = path.join(root, "worker-policy.json");
    const stored = { embyPath: "/stored", containerPath: "/stored-local", readable: true };
    const storedAudio = { normalPath: "/stored-local", companionPath: "/stored-audio", readable: true };
    const managed = { embyPath: "/primary", containerPath: "/local", alignedAudioGroup: "Films" };
    const audio = { normalPath: "/local", companionPath: "/audio" };
    const status = async (suffix = "", cookie = owner) =>
      (await app.inject({ url: "/api/setup/status" + suffix, headers: { cookie } })).json().draft;
    await store.update(({ configuration }) => {
      configuration.mediaPaths = [stored];
      configuration.companionAudio.pathMappings = [storedAudio];
    });
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", policy);
    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([managed]));
    vi.stubEnv("HEARALONG_COMPANION_PATH_MAPPINGS", JSON.stringify([audio]));
    await restart();
    await configureServer(query);
    expect(await status()).toMatchObject({ mediaPathsOverride: "managed", mediaPaths: [managed],
      companionAudio: { pathMappingsOverride: "managed", pathMappings: [audio] } });
    expect(await status(query)).not.toHaveProperty("mediaPathsOverride");
    expect((await status(query)).companionAudio.pathMappings).toMatchObject([audio]);
    expect(localMediaPath("/primary/title")).toBe("/local/title");
    expect(overlayPathFor("/local/title")).toBe("/audio/title");
    expect(withMediaServer(store, id, () => localMediaPath("/fixture/title"))).toBe(root + "/title");
    expect(JSON.parse(await readFile(policy, "utf8")).arrIntegration.receiptMappings)
      .toEqual([{ canonicalRoot: "/primary", outputGroup: "Films" }]);
    expect((await app.inject({ method: "POST", url: "/api/setup/media", headers: { cookie: owner },
      payload: { mappings: [stored] } })).statusCode).toBe(400);
    const save = (payload: object) => app.inject({ method: "POST", url: "/api/setup/companion-audio", headers: { cookie: owner }, payload });
    expect((await save({ source: "separate-library", pathMappings: [storedAudio] })).statusCode).toBe(400);
    expect((await save({ source: "separate-library" })).statusCode).toBe(200);
    const hidden = await status("", await signIn("Listener"));
    expect(hidden.mediaPaths).toEqual([]);
    expect(hidden.companionAudio.pathMappings).toEqual([]);
    expect(hidden).not.toHaveProperty("mediaPathsOverride");

    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([managed, { embyPath: "/bad" }]));
    vi.stubEnv("HEARALONG_COMPANION_PATH_MAPPINGS", "not-json");
    await restart();
    expect(await status()).toMatchObject({ mediaPathsOverride: "invalid", mediaPaths: [],
      companionAudio: { pathMappingsOverride: "invalid", pathMappings: [] } });
    expect(localMediaPath("/stored/title")).toBeNull();
    expect(overlayPathFor("/stored-local/title")).toBeNull();
    expect(JSON.parse(await readFile(policy, "utf8")).arrIntegration.receiptMappings).toEqual([]);
    expect((await save({ source: "separate-library" })).statusCode).toBe(400);
    expect((await status(query)).mediaPaths).toMatchObject([{ embyPath: "/fixture", containerPath: root }]);

    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", "");
    vi.stubEnv("HEARALONG_COMPANION_PATH_MAPPINGS", "[]");
    await restart();
    const restored = await status();
    expect(restored.mediaPathsOverride).toBeUndefined();
    expect(restored.companionAudio.pathMappingsOverride).toBeUndefined();
    expect(restored.mediaPaths).toEqual([stored]);
    expect(restored.companionAudio.pathMappings).toEqual([storedAudio]);
    expect(localMediaPath("/stored/title")).toBe("/stored-local/title");
    expect(overlayPathFor("/stored-local/title")).toBe("/stored-audio/title");
  });

  it.each(["options", "test"])("discards provider %s returned after authorization or settings change", async operation => {
    const actor = accounts.create("Fixture admin", "admin", { embyUserId: null, embyDeviceId: null }, hashSecret(loginPassword));
    const headers = { cookie: "hearalong_owner=" + accounts.issueSession(actor.id, Date.now() + 60_000) };
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/Users")) {
        if (operation === "options") accounts.setEnabled(actor.id, false);
        else await store.update(({ configuration }) => { configuration.emby.serverId = "changed"; });
      }
      return providerFixture(input, init);
    });
    const response = operation === "options"
      ? await app.inject({ url: "/api/setup/media-server/options", headers })
      : await app.inject({ method: "POST", url: "/api/setup/media-server/test", headers, payload: { url: emby } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toContain("Authorization or server settings changed");
    expect(response.body).not.toContain("Shared spelling");
  });

  it.each(["default", "additional"])("preserves %s key rotations but never revives grants after a replacement", async kind => {
    const second = await addSecond();
    const additional = kind === "additional";
    const suffix = additional ? second : "";
    const url = additional ? jellyfin : emby;
    const provider = additional ? "jellyfin" : "emby";
    const key = additional ? secondaryKey : primaryKey;
    const id = additional ? store.configuration.mediaServers![0]!.id : "default";
    const policy = path.join(root, "worker-policy.json");
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", policy);
    const listener = accounts.list()[0]!;
    const primary = embyConnection().grantSource;
    const other = embyConnection("jellyfin", jellyfin, "", "Jellyfin-identity").grantSource;
    const [removed, retained] = additional ? [other, primary] as const : [primary, other] as const;
    accounts.linkListener(listener.id, { grantSource: other, embyUserId: "same-profile", embyDeviceId: null });
    await store.update(({ configuration, secrets }) => {
      const server = additional ? configuration.mediaServers![0]! : configuration;
      server.access.userId = "same-profile";
      server.mediaPaths = [{ embyPath: "/fixture", containerPath: root, readable: true }];
      if (additional) secrets.mediaServerKeys![id] = "retired-key";
      else secrets.embyApiKey = "retired-key";
    });
    store.applyRuntime();
    await store.reconcileWorkerPolicy();
    const save = (apiKey: string) => app.inject({ method: "POST", url: "/api/setup/media-server" + suffix,
      headers: { cookie: owner }, payload: { url, provider, apiKey } });
    expect((await save(key)).json().status.draft).toMatchObject({ access: { userId: "same-profile" },
      mediaPaths: [{ embyPath: "/fixture" }] });
    expect(accounts.forMediaServer(listener, removed).grantSource).toBe(removed);

    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).endsWith("/System/Info") ? Response.json({ ProductName: "Jellyfin", Id: "replacement" }) : providerFixture(input, init));
    expect((await save("")).statusCode).toBe(400);
    expect(accounts.forMediaServer(listener, removed).grantSource).toBe(removed);
    vi.spyOn(accounts, "revokeMediaServerGrants").mockImplementation(() => { throw new Error("Interrupted"); });
    expect((await save(key)).statusCode).toBe(503);
    const disk = (await readSetupPair(root)).configuration;
    expect(disk.pendingMediaServerRemovals).toEqual([{ id, grantSource: removed, replacement: true }]);
    expect(additional ? disk.mediaServers![0]! : disk).toMatchObject({ access: { userId: "" }, mediaPaths: [] });
    if (!additional) expect(JSON.parse(await readFile(policy, "utf8")).arrIntegration.receiptMappings).toEqual([]);
    vi.stubGlobal("fetch", providerFixture);
    expect((await save(key)).statusCode).toBe(503);
    await restart();
    expect(store.configuration.pendingMediaServerRemovals).toBeUndefined();
    expect((await save(key)).statusCode).toBe(200);
    expect(accounts.forMediaServer(listener, removed).grantSource).toBeNull();
    expect(accounts.forMediaServer(listener, retained).grantSource).toBe(retained);
  });

  it("reports effective shared-device access per server without deleting a temporarily blocked grant", async () => {
    const query = await addSecond();
    const row = store.configuration.mediaServers![0]!;
    const account = accounts.list()[0]!;
    const first = embyConnection().grantSource;
    const second = embyConnection(row.provider, row.url, "", row.serverId).grantSource;
    for (const grantSource of [first, second]) {
      accounts.linkListener(account.id, { grantSource, embyDeviceId: "same-device", embyUserId: null });
    }
    await store.update(({ configuration }) => {
      const extra = configuration.mediaServers![0]!;
      extra.access.userId = "same-profile";
      extra.mediaPaths = [{ embyPath: "/fixture", containerPath: root, readable: true }];
      configuration.access.allowAllDevices = false;
      configuration.access.deviceSelectionVersion = 1;
      configuration.access.allowedDevices = [];
    });
    store.applyRuntime();
    const headers = { cookie: await signIn("Listener") };
    const status = async (scope: string) => (await app.inject({ url: "/api/setup/status" + scope, headers })).json();
    expect(await status("")).toMatchObject({ mediaServers: [{ id: row.id }], account: { playbackAccess: "none" } });
    const secondary = await status(query);
    expect(secondary.mediaServers).toMatchObject([{ id: row.id }]);
    expect(secondary.account.playbackAccess).toBeUndefined();
    expect(accounts.forMediaServer(account, first).embyDeviceId).toBe("same-device");
    await store.update(({ configuration }) => { configuration.access.allowedDevices = ["same-device"]; });
    store.applyRuntime();
    expect((await status(query)).mediaServers).toMatchObject([{ id: "default" }, { id: row.id }]);
    expect((await status("")).account.playbackAccess).toBeUndefined();
  });

  it("removes only the confirmed media connection, keys and grants without deleting accounts", async () => {
    const headers = { cookie: owner };
    const query = await addSecond();
    const target = store.configuration.mediaServers![0]!;
    const listener = accounts.list()[0]!;
    const primarySource = embyConnection().grantSource;
    const secondarySource = embyConnection(target.provider, target.url, "", target.serverId).grantSource;
    accounts.linkListener(listener.id, { grantSource: secondarySource, embyUserId: "same-profile", embyDeviceId: null });
    const path = "/api/setup/media-server";
    const remove = (params: string, url: string, cookie = owner) => app.inject({
      method: "DELETE", url: path + params, headers: { cookie }, payload: { url },
    });
    expect((await remove(query, jellyfin, await signIn("Listener"))).statusCode).toBe(403);
    expect((await remove(query, emby)).statusCode).toBe(400);
    expect((await remove("", emby)).statusCode).toBe(400);

    const response = await remove(query, jellyfin);
    expect(response.statusCode).toBe(200);
    expect(response.json().mediaServers.map((row: { id: string }) => row.id)).toEqual(["default"]);
    expect((await app.inject({ url: "/api/setup/status" + query, headers })).statusCode).toBe(404);
    expect((await readSetupPair(root)).secrets.mediaServerKeys?.[target.id]).toBeUndefined();
    expect(accounts.forMediaServer(listener, secondarySource).grantSource).toBeNull();
    expect(accounts.forMediaServer(listener, primarySource).grantSource).toBe(primarySource);

    const last = await remove("", emby);
    expect(last.statusCode).toBe(200);
    expect(last.json()).toMatchObject({ mode: "setup", ownerPasswordConfigured: true, mediaServers: [] });
    const saved = await readSetupPair(root);
    expect(saved.secrets.embyApiKey).toBe("");
    expect(saved.configuration.mediaPaths).toEqual([]);
    expect(accounts.forMediaServer(listener, primarySource).grantSource).toBeNull();
    expect(accounts.account(listener.id)?.enabled).toBe(true);
  });

  it.each(["default", "additional"] as const)("recovers a %s disconnect after a failed grant write and restart", async kind => {
    const additional = kind === "additional";
    const query = additional ? await addSecond() : "";
    if (additional) await configureServer(query);
    const url = additional ? jellyfin : emby;
    const row = additional ? store.configuration.mediaServers![0]! : { id: "default", provider: "emby" as const, serverId: "Emby-identity" };
    const removedSource = embyConnection(row.provider, url, "", row.serverId).grantSource;
    const retainedSource = additional ? embyConnection().grantSource : embyConnection("jellyfin", jellyfin, "", "Jellyfin-identity").grantSource;
    const listener = accounts.list()[0]!;
    const profileGrant = (grantSource: string) => ({ embyUserId: "same-profile", embyDeviceId: null, grantSource });
    accounts.linkListener(listener.id, profileGrant(removedSource));
    accounts.linkListener(listener.id, profileGrant(retainedSource));
    const withDatabase = (sql: string) => {
      const db = openPrivateDatabase(database());
      try { db.exec(sql); } finally { db.close(); }
    };
    withDatabase("CREATE TRIGGER fixture_failed_grant_write BEFORE DELETE ON account_media_grants BEGIN SELECT RAISE(ABORT, 'Fixture write failure'); END");
    const endpoint = "/api/setup/media-server";
    const removed = await app.inject({ method: "DELETE", url: endpoint + query, headers: { cookie: owner }, payload: { url } });
    expect(removed.statusCode, removed.body).toBe(503);
    expect(removed.body).not.toContain("Fixture write failure");
    expect((await readSetupPair(root)).configuration.pendingMediaServerRemovals).toEqual([{ id: row.id, grantSource: removedSource }]);
    expect(accounts.forMediaServer(listener, removedSource).grantSource).toBe(removedSource);

    // Reopen both on-disk stores before allowing the interrupted grant write to succeed.
    await restart();
    const reconnect = () => app.inject({ method: "POST", url: endpoint, headers: { cookie: owner }, payload: {
      url, provider: row.provider, apiKey: additional ? secondaryKey : primaryKey, add: additional,
    } });
    expect((await reconnect()).statusCode).toBe(503);
    const prior = { cookie: await signIn("Listener") };
    if (additional) {
      expect((await app.inject({ url: "/api/session" + query, headers: prior })).statusCode).toBe(404);
      expect((await app.inject({ url: "/api/session", headers: prior })).json().nowPlaying?.title).toBe("Emby fixture movie");
    }

    withDatabase("DROP TRIGGER fixture_failed_grant_write");
    await restart();
    expect((await readSetupPair(root)).configuration.pendingMediaServerRemovals).toBeUndefined();
    const added = await reconnect();
    expect(added.statusCode, added.body).toBe(200);
    const rebound = additional ? `?server=${added.json().status.mediaServers.find((server: { provider: string }) => server.provider === "jellyfin").id}` : "";
    expect(accounts.forMediaServer(listener, removedSource).grantSource).toBeNull();
    expect(accounts.forMediaServer(listener, retainedSource).grantSource).toBe(retainedSource);
    await configureServer(rebound);
    const credentials = { cookie: owner };
    if (!additional) expect((await app.inject({ method: "POST", url: "/api/setup/finish", headers: credentials })).statusCode).toBe(200);
    const listenerHeaders = { cookie: await signIn("Listener") };
    expect((await app.inject({ url: "/api/session" + rebound, headers: listenerHeaders })).json().nowPlaying).toBeNull();
    const grant = `/api/admin/accounts/${listener.id}/grant${rebound}`;
    const list = await app.inject({ url: "/api/admin/accounts" + rebound, headers: credentials });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json()).toEqual(expect.arrayContaining([expect.objectContaining({ id: listener.id, needsRelink: true })]));
    expect((await app.inject({ method: "PUT", url: grant, headers: credentials,
      payload: { embyUserId: "same-profile" } })).statusCode).toBe(200);
    expect(accounts.forMediaServer(listener, removedSource).grantSource).toBe(removedSource);
    const freshHeaders = { cookie: await signIn("Listener") }; // Grant changes revoke existing sessions.
    expect((await app.inject({ url: "/api/session" + rebound, headers: freshHeaders })).json().nowPlaying?.title)
      .toBe(additional ? "Jellyfin fixture movie" : "Emby fixture movie");
  });

  it("retires removed catalogs after in-flight work and preserves them when the disconnect write fails", async () => {
    const headers = { cookie: owner };
    await app.inject({ url: "/api/library/scan-status", headers });
    for (let cycle = 0; cycle < 3; cycle++) {
      const query = await addSecond();
      await configureServer(query);
      const id = new URLSearchParams(query.slice(1)).get("server");
      const filename = `library-${id}.sqlite`;
      await vi.waitFor(async () => expect((await app.inject({ url: "/api/library/scan-status" + query, headers })).json().scanning).toBe(false));
      const disconnect = () => app.inject({ method: "DELETE", url: "/api/setup/media-server" + query, headers, payload: { url: jellyfin } });
      vi.spyOn(store, "update").mockRejectedValueOnce(new Error("Fixture configuration write failure."));
      expect((await disconnect()).statusCode).toBe(400);
      expect(await readdir(root)).toContain(filename);
      expect((await app.inject({ url: "/api/library/scan-status" + query, headers })).statusCode).toBe(200);
      vi.restoreAllMocks();

      let release!: () => void;
      const wait = new Promise<void>(resolve => { release = resolve; });
      let fetching = false;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === jellyfin && url.pathname.endsWith("/Items")) { fetching = true; await wait; }
        return providerFixture(input, init);
      });
      expect((await app.inject({ method: "POST", url: "/api/library/refresh" + query, headers })).statusCode).toBe(202);
      let deletion: ReturnType<typeof disconnect> | undefined;
      try {
        await vi.waitFor(() => expect(fetching).toBe(true));
        deletion = disconnect();
        await vi.waitFor(() => expect(store.configuration.mediaServers?.some(server => server.id === id)).toBe(false));
        expect(await readdir(root)).toContain(filename);
        expect((await app.inject({ url: "/api/library/scan-status" + query, headers })).statusCode).toBe(404);
      } finally {
        release();
      }
      expect((await deletion)!.statusCode).toBe(200);
      const files = await readdir(root);
      expect(files.filter(file => file.startsWith(filename))).toEqual([]);
      expect(files).toContain("library.sqlite");
      if (process.platform === "linux") {
        const fds = await readdir("/proc/self/fd");
        const targets = await Promise.all(fds.map(fd => readlink(`/proc/self/fd/${fd}`).catch(() => "")));
        expect(targets.filter(target => target.includes(filename))).toEqual([]);
      }
    }
  });

  it("persists both servers, keeps their playback and catalogs separate, and requires an independent grant", async () => {
    const headers = { cookie: owner };
    const server = await addSecond();
    expect((await app.inject({ url: "/api/session" + server, headers })).statusCode).toBe(503);
    await configureServer(server);
    const saved = await readSetupPair(root);
    expect(saved.secrets.embyApiKey).toBe(primaryKey);
    expect(Object.values(saved.secrets.mediaServerKeys ?? {})).toEqual([secondaryKey]);
    expect(saved.configuration.emby.url).toBe(emby);
    expect(saved.configuration.mediaServers?.[0]?.mediaPaths[0]?.containerPath).toBe(root);
    const playing = await Promise.all(["", server].map(query => app.inject({ url: "/api/session" + query, headers })));
    expect(playing.map(response => response.json().nowPlaying?.title)).toEqual(["Emby fixture movie", "Jellyfin fixture movie"]);
    expect(playing.map(response => response.json().sessionId)).toEqual(["same-session", "same-session"]);
    const controls = await Promise.all(["", server].map(query => app.inject({
      method: "POST", url: "/api/session/same-session/control" + query, headers, payload: { command: "pause" },
    })));
    expect(controls.map(response => response.statusCode)).toEqual([204, 204]);
    await Promise.all(["", server].map(query => app.inject({ method: "POST", url: "/api/library/refresh" + query, headers })));
    await vi.waitFor(async () => {
      const pages = await Promise.all(["", server].map(query => app.inject({ url: "/api/library" + query, headers })));
      expect(pages.map(response => response.json().items?.[0]?.title)).toEqual(["Emby fixture movie", "Jellyfin fixture movie"]);
    });
    const listenerHeaders = { cookie: await signIn("Listener") };
    const denied = await app.inject({ url: "/api/session" + server, headers: listenerHeaders });
    expect(denied.json().nowPlaying).toBeNull();
    expect((await app.inject({ url: "/api/library" + server, headers: listenerHeaders })).statusCode).toBe(403);
    const listener = accounts.list()[0]!;
    const granted = await app.inject({ method: "PUT", url: `/api/admin/accounts/${listener.id}/grant${server}`, headers,
      payload: { embyUserId: "same-profile" } });
    expect(granted.statusCode, granted.body).toBe(200);
    listenerHeaders.cookie = await signIn("Listener");
    const authorized = await Promise.all(["", server].map(query => app.inject({ url: "/api/session" + query, headers: listenerHeaders })));
    expect(authorized.map(response => response.json().nowPlaying?.title)).toEqual(["Emby fixture movie", "Jellyfin fixture movie"]);
    const libraries = await Promise.all(["", server].map(query => app.inject({ url: "/api/library" + query, headers: listenerHeaders })));
    expect(libraries.map(response => response.json().items?.[0]?.title)).toEqual(["Emby fixture movie", "Jellyfin fixture movie"]);
    const status = (await app.inject({ url: "/api/setup/status" + server, headers: listenerHeaders })).json();
    expect(status.mediaServers).toHaveLength(2);
    expect(status.mediaServers.every((row: { url?: string }) => !row.url)).toBe(true);
    const grantUrl = `/api/admin/accounts/${listener.id}/grant${server}`;
    expect((await app.inject({ method: "DELETE", url: grantUrl, headers: listenerHeaders })).statusCode).toBe(403);
    expect((await app.inject({ method: "DELETE", url: grantUrl, headers })).json().needsRelink).toBe(true);
    expect((await app.inject({ method: "PUT", url: `/api/admin/accounts/${listener.id}/grant`, headers,
      payload: { embyUserId: "same-profile" } })).statusCode).toBe(200);
    const audit = accounts.recentSecurityEvents();
    const alternateId = new URLSearchParams(server.slice(1)).get("server");
    expect(audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "change-grant", target: listener.id, serverId: "default", status: 200 }),
      expect.objectContaining({ action: "change-grant", target: listener.id, serverId: alternateId, status: 200 }),
      expect.objectContaining({ action: "revoke-grant", target: listener.id, serverId: alternateId, status: 403 }),
      expect.objectContaining({ action: "change-media-paths", serverId: alternateId, status: 200 }),
    ]));
    expect(JSON.stringify(audit)).not.toMatch(/fixture-jellyfin-only|https:\/\/jellyfin|same-profile/);
    listenerHeaders.cookie = await signIn("Listener");
    expect((await app.inject({ url: "/api/session" + server, headers: listenerHeaders })).json().nowPlaying).toBeNull();
    expect((await app.inject({ url: "/api/session", headers: listenerHeaders })).json().nowPlaying?.title).toBe("Emby fixture movie");
    expect((await app.inject({ url: "/api/session?server=invalid", headers })).statusCode).toBe(404);
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).startsWith(jellyfin)) throw new Error("Jellyfin fixture offline");
      return providerFixture(input, init);
    });
    const [stillPlaying, offline] = await Promise.all(["", server].map(query => app.inject({ url: "/api/session" + query, headers })));
    expect(stillPlaying?.json().nowPlaying?.title).toBe("Emby fixture movie");
    expect(offline?.statusCode).toBe(502);
    expect((await app.inject({ url: "/api/media-server/health" + server, headers })).statusCode).toBe(503);
    expect((await app.inject({ url: "/api/media-server/health", headers })).statusCode).toBe(200);
  });

  it("uses the existing settings, catalog, and authorization boundaries for all three providers", async () => {
    const headers = { cookie: owner };
    const second = await addSecond();
    await configureServer(second);
    const added = await app.inject({ method: "POST", url: "/api/setup/media-server", headers,
      payload: { url: plex, provider: "plex", apiKey: plexKey, add: true } });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.body).not.toContain(plexKey);
    const plexRow = added.json().status.mediaServers.find((row: { provider: string }) => row.provider === "plex");
    const third = "?server=" + plexRow.id;
    expect((await app.inject({ method: "POST", url: "/api/setup/access" + third, headers,
      payload: { userId: "plex-token-library", allowAllDevices: true } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/setup/media" + third, headers,
      payload: { mappings: [{ embyPath: "/fixture", containerPath: root }] } })).statusCode).toBe(200);
    const saved = await readSetupPair(root);
    expect(saved.configuration.mediaServers?.map(row => row.provider)).toEqual(["jellyfin", "plex"]);
    expect(saved.secrets.mediaServerKeys?.[plexRow.id]).toBe(plexKey);
    const scopes = ["", second, third];
    const session = await Promise.all(scopes.map(query => app.inject({ url: "/api/session" + query, headers })));
    expect(session.map(result => result.json().nowPlaying?.title)).toEqual(["Emby fixture movie", "Jellyfin fixture movie", "Plex fixture movie"]);
    for (const scope of scopes) {
      const options = (await app.inject({ url: "/api/setup/media-server/options" + scope, headers })).json();
      expect(options.devices).toMatchObject([{ id: "same-device", listenerEligible: true }]);
      const submit = (url: string, payload: object) => app.inject({ method: "POST", url: url + scope, headers, payload });
      const invalidMapping = await submit("/api/setup/media", { mappings: [{ containerPath: root }] });
      expect(invalidMapping.statusCode).toBe(400);
      expect(invalidMapping.json().error).toBe("Media server path is required.");
      expect((await submit("/api/setup/access", { userId: "missing", allowAllDevices: true })).statusCode).toBe(400);
      expect((await submit("/api/setup/access", { userId: options.users[0].id })).statusCode).toBe(400);
      expect((await submit("/api/setup/access", { userId: options.users[0].id,
        allowAllDevices: false, allowedDevices: ["removed"] })).statusCode).toBe(400);
      const unsupported = await submit("/api/session/same-session/prepare", { streamIndex: 0 });
      expect(unsupported.statusCode).toBe(409);
      expect(unsupported.json().error).toMatch(/cannot switch audio tracks remotely/);
    }
    expect(await readSetupPair(root)).toEqual(saved);
    await Promise.all(scopes.map(query => app.inject({ method: "POST", url: "/api/library/refresh" + query, headers })));
    await vi.waitFor(async () => {
      const pages = await Promise.all(scopes.map(query => app.inject({ url: "/api/library" + query, headers })));
      expect(pages.map(result => result.json().items?.[0]?.title)).toEqual(["Emby fixture movie", "Jellyfin fixture movie", "Plex fixture movie"]);
    });
    const target = accounts.list()[0]!;
    const grantRoute = `/api/admin/accounts/${target.id}/grant${third}`;
    expect((await app.inject({ method: "PUT", url: grantRoute, headers, payload: { embyUserId: "plex-token-library" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "PUT", url: grantRoute, headers, payload: { embyDeviceId: "same-device" } })).statusCode).toBe(200);
    const listener = { cookie: await signIn("Listener") };
    expect((await app.inject({ url: "/api/session" + third, headers: listener })).json().nowPlaying?.title).toBe("Plex fixture movie");
    expect((await app.inject({ url: "/api/library" + third, headers: listener })).statusCode).toBe(403);
  });

  it("links a Plex account, restricts its Browse, artwork and playback, and fails closed on revocation", async () => {
    const personal = "fixture-listener-only", cloud = "fixture-cloud-only";
    let denied = false, bypass = false, switchedUser = false;
    const movie = (id: string, title: string) => ({ ratingKey: id, type: "movie", title, duration: 60000,
      Media: [{ id: 5, Part: [{ id: 6, file: `/fixture/${id}.mkv`, Stream: [{ id: 7, index: 0, streamType: 2, languageCode: "eng" }] }] }] });
    const visible = movie("42", "Plex allowed movie"), hidden = movie("43", "Plex restricted movie");
    let clientId: string | null = null;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      const headers = new Headers(init?.headers);
      const token = headers.get("X-Plex-Token");
      const reply = (data: object) => Response.json({ MediaContainer: data });
      if (url.origin === "https://plex.tv" && url.pathname === "/api/v2/pins") {
        expect(token).toBeNull();
        expect(init?.method).toBe("POST");
        clientId = headers.get("X-Plex-Client-Identifier");
        return Response.json({ id: 916, code: "synthetic-pin" });
      }
      if (url.origin === "https://plex.tv" && url.pathname === "/api/v2/pins/916") {
        expect(headers.get("X-Plex-Client-Identifier")).toBe(clientId);
        return Response.json({ authToken: cloud });
      }
      if (url.origin === "https://plex.tv" && url.pathname === "/api/v2/user") {
        expect(token).toBe(cloud);
        return Response.json({ id: 91, username: "QA Plex Listener" });
      }
      if (url.origin === "https://clients.plex.tv" && url.pathname === "/api/v2/resources") {
        expect(token).toBe(cloud);
        return Response.json([{ clientIdentifier: "Plex-identity", provides: "server", owned: false, accessToken: personal,
          connections: [{ uri: "http://untrusted.fixture" }] }]);
      }
      if (url.origin !== plex) return providerFixture(input, init);
      expect(token).not.toBe(cloud);
      if (token !== plexKey && token !== personal) return new Response(null, { status: bypass ? 200 : 401 });
      if (token === personal) {
        expect(headers.get("X-Plex-Client-Identifier")).toBe(clientId);
        if (denied) return new Response(null, { status: 403 });
      }
      const visibleOnly = token === personal;
      switch (url.pathname) {
        case "/library/sections/1/all": return reply({ size: visibleOnly ? 1 : 2, offset: 0, totalSize: visibleOnly ? 1 : 2,
          Metadata: visibleOnly ? [visible] : [visible, hidden] });
        case "/library/metadata/42": return reply({ size: 1, Metadata: [visible] });
        case "/library/metadata/42/thumb": return new Response("image", { headers: { "Content-Type": "image/png" } });
        case "/library/metadata/43": return visibleOnly ? new Response(null, { status: 404 }) : reply({ size: 1, Metadata: [hidden] });
        case "/status/sessions": {
          expect(visibleOnly).toBe(false);
          return reply({ size: 3, Metadata: [
            { ...visible, viewOffset: 750, Session: { id: "own-session" }, User: { id: switchedUser ? "92" : "91" }, Player: { machineIdentifier: "own-device", state: "playing" } },
            { ...visible, viewOffset: 750, Session: { id: "other-session" }, User: { id: 1 }, Player: { machineIdentifier: "other-device", state: "playing" } },
            { ...hidden, viewOffset: 750, Session: { id: "hidden-session" }, User: { id: "91" }, Player: { machineIdentifier: "hidden-device", state: "playing" } },
          ] });
        }
        default: return plexFixture(url, { ...init, headers: { "X-Plex-Token": plexKey } });
      }
    });
    const headers = { cookie: owner };
    const added = await app.inject({ method: "POST", url: "/api/setup/media-server", headers,
      payload: { url: plex, provider: "plex", apiKey: plexKey, add: true } });
    const query = "?server=" + added.json().status.mediaServers.find((row: { provider: string }) => row.provider === "plex").id;
    const call = (method: "GET" | "POST" | "PUT" | "DELETE", pathname: string, payload?: object, cookie = owner, scope = query) =>
      app.inject({ method, url: pathname + scope, headers: { cookie }, ...(payload ? { payload } : {}) });
    expect((await call("POST", "/api/setup/access", { userId: "plex-token-library", allowAllDevices: true })).statusCode).toBe(200);
    expect((await call("POST", "/api/setup/media", { mappings: [{ embyPath: "/fixture", containerPath: root }] })).statusCode).toBe(200);
    await call("POST", "/api/library/refresh");
    await vi.waitFor(async () => expect((await call("GET", "/api/library")).json().total).toBe(2));
    const target = accounts.list()[0]!;
    const startRoute = "/api/admin/plex-profile/start", checkRoute = "/api/admin/plex-profile/check";
    expect((await call("POST", startRoute, { listenerId: target.id }, await signIn("Listener"))).statusCode).toBe(403);
    const started = await call("POST", startRoute, { listenerId: target.id });
    expect(started.statusCode, started.body).toBe(200);
    const { challenge, url } = started.json();
    expect(url).toMatch(/^https:\/\/app.plex.tv\/auth#/);
    expect((await call("POST", checkRoute, { challenge }, owner)).statusCode).toBe(400);
    expect((await call("POST", checkRoute, { listenerId: target.id, challenge }, await signIn("Owner"))).statusCode).toBe(400);
    expect((await call("POST", checkRoute, { listenerId: target.id, challenge }, owner, "")).statusCode).toBe(400);
    const verified = await call("POST", checkRoute, { listenerId: target.id, challenge });
    expect(verified.json()).toEqual({ status: "verified", profileName: "QA Plex Listener" });
    const grant = `/api/admin/accounts/${target.id}/grant`;
    const unavailable = vi.spyOn(accounts, "linkListener").mockImplementationOnce(() => { throw new Error("Fixture storage temporarily unavailable."); });
    expect((await call("PUT", grant, { plexLinkChallenge: challenge })).statusCode).toBe(400);
    unavailable.mockRestore();
    const saved = await call("PUT", grant, { plexLinkChallenge: challenge });
    expect(saved.json()).toMatchObject({ plexProfileName: "QA Plex Listener", needsRelink: false });
    expect(saved.body).not.toContain(personal);
    expect((await call("PUT", grant, { plexLinkChallenge: challenge })).statusCode).toBe(400);
    const listener = await signIn("Listener");
    expect((await call("GET", "/api/setup/status", undefined, listener)).json().account.canBrowse).toBe(true);
    expect((await call("GET", "/api/library", undefined, listener)).json().items.map((item: { title: string }) => item.title)).toEqual([visible.title]);
    expect((await call("GET", "/api/library/artwork/plex:42", undefined, listener)).statusCode).toBe(200);
    expect((await call("GET", "/api/library/artwork/plex:43", undefined, listener)).statusCode).toBe(404);
    expect((await call("GET", "/api/session", undefined, listener)).json().availableSessions.map((session: { id: string }) => session.id)).toEqual(["own-session"]);
    expect((await call("POST", "/api/session/own-session/control", { command: "pause" }, listener)).statusCode).toBe(403);
    switchedUser = true;
    expect((await call("GET", "/api/session", undefined, listener)).json().nowPlaying).toBeNull();
    bypass = true;
    expect((await call("GET", "/api/library", undefined, listener)).statusCode).toBe(503);
    bypass = false;
    denied = true;
    expect((await call("GET", "/api/library", undefined, listener)).statusCode).toBe(503);
    expect((await call("GET", "/api/library/artwork/plex:42", undefined, listener)).statusCode).toBe(404);
    expect((await call("DELETE", grant)).json().needsRelink).toBe(true);
    expect((await call("GET", "/api/library", undefined, listener)).statusCode).toBe(403);
    expect((await call("GET", "/api/session", undefined, listener)).json().nowPlaying).toBeNull();
  });
});
