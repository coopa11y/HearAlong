import Fastify, { type FastifyInstance } from "fastify";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { applyPersistentRuntime } from "./config.js";
import { embyConnection } from "./emby-connection.js";
import { registerMediaServerScope } from "./media-server-scope.js";
import { registerPlaybackRoutes } from "./playback-routes.js";
import { registerLibraryRoutes } from "./library-routes.js";
import { LibraryCatalogs } from "./library-catalogs.js";
import { AccountStore } from "./setup/accounts.js";
import { registerAccessPolicy, registerAccountRoutes } from "./setup/account-routes.js";
import { SetupAuth } from "./setup/auth.js";
import { hashSecret } from "./setup/password-test-support.js";
import { registerSetupRoutes } from "./setup/routes.js";
import { SetupStore } from "./setup/store.js";
import { registerSecurityAudit } from "./setup/security-audit.js";
import { emby, jellyfin, secondaryKey, primaryKey, providerFixture } from "./provider-test-support.js";
export {
  emby,
  jellyfin,
  primaryKey,
  secondaryKey,
  plex,
  plexKey,
  plexFixture,
  providerFixture,
} from "./provider-test-support.js";
export const loginPassword = randomBytes(20).toString("hex");
export function serverFixture() {
  let root: string;
  let app: FastifyInstance;
  let store: SetupStore;
  let accounts: AccountStore;
  let catalogs: LibraryCatalogs;
  let owner: string;
  const database = () => path.join(root, "accounts.sqlite");

  async function signIn(username: string) {
    const result = await app.inject({
      method: "POST",
      url: "/api/setup/login",
      payload: { username, password: loginPassword },
    });
    expect(result.statusCode).toBe(204);
    return String(result.headers["set-cookie"]).split(";")[0]!;
  }

  async function startServer() {
    catalogs = new LibraryCatalogs(store, () => {
      throw new Error("Fixture catalog refresh failed");
    });
    const auth = new SetupAuth(store, accounts);
    app = Fastify();
    registerSecurityAudit(app, auth);
    registerMediaServerScope(app, store);
    registerAccessPolicy(app, auth);
    registerSetupRoutes(app, store, auth, {
      onFinished: () => catalogs.refreshCurrent(),
      onSourcesChanged: () => {
        void catalogs.refreshDue(true);
      },
      retireCatalog: id => catalogs.retire(id),
    });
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
    accounts.create(
      "Listener",
      "listener",
      { embyUserId: "same-profile", embyDeviceId: null, grantSource: primary.grantSource },
      digest,
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => providerFixture(input, init)),
    );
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
  async function addSecond() {
    const headers = { cookie: owner };
    const response = await app.inject({
      method: "POST",
      url: "/api/setup/media-server",
      headers,
      payload: { url: jellyfin, provider: "jellyfin", apiKey: secondaryKey, add: true },
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain(secondaryKey);
    const { id } = response.json().status.mediaServers.find((row: { provider: string }) => row.provider === "jellyfin");
    return `?server=${id}`;
  }

  async function configureServer(server: string) {
    const headers = { cookie: owner };
    const profile = await app.inject({
      method: "POST",
      url: "/api/setup/access" + server,
      headers,
      payload: { userId: "same-profile", allowAllDevices: true },
    });
    expect(profile.statusCode, profile.body).toBe(200);
    const media = await app.inject({
      method: "POST",
      url: "/api/setup/media" + server,
      headers,
      payload: { mappings: [{ embyPath: "/fixture", containerPath: root }] },
    });
    expect(media.statusCode, media.body).toBe(200);
  }
  return {
    signIn,
    restart,
    addSecond,
    configureServer,
    database,
    get app() {
      return app;
    },
    get root() {
      return root;
    },
    get store() {
      return store;
    },
    get accounts() {
      return accounts;
    },
    get catalogs() {
      return catalogs;
    },
    get owner() {
      return owner;
    },
  };
}
