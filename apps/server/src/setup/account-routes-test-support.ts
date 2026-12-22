import Fastify, { type FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { ManagedAccount } from "@hearalong/shared";
import { LibraryCatalog } from "../library.js";
import { registerLibraryRoutes } from "../library-routes.js";
import { config } from "../config.js";
import { embyConnection } from "../emby-connection.js";
import { AccountStore, OWNER_ID } from "./accounts.js";
import { registerAccessPolicy, registerAccountRoutes } from "./account-routes.js";
import { SetupAuth } from "./auth.js";
import { hashSecret } from "./password-test-support.js";
import { registerSetupRoutes } from "./routes.js";
import { SetupStore } from "./store.js";
import { registerSecurityAudit } from "./security-audit.js";

vi.mock("./emby-setup.js", () => ({
  inspectEmby: async () => ({
    users: [{ id: "emby-one", name: "Emby One" }],
    devices: [
      { id: "shared", name: "Shared TV", shareable: true },
      { id: "unstable", name: "Old client" },
    ],
    libraries: [],
    serverName: "A test server",
    serverId: "test-server",
  }),
}));
vi.mock("../status.js", () => ({ currentStatus: vi.fn() }));

export const grant = { embyUserId: "emby-one", embyDeviceId: null };
export const ownerPassword = randomBytes(24).toString("base64url");
export const listenerPassword = randomBytes(24).toString("base64url");

export function profilePng(pixel: number, size = 128, scanRows = 128) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = size * 4 + 1;
  const pixels = Buffer.alloc(stride * scanRows);
  pixels[1] = pixel;
  function chunk(type: string, data = Buffer.alloc(0)) {
    const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
    bytes.writeUInt32BE(data.length, 0);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("tEXt", Buffer.from("Description\0Original profile metadata")),
    chunk("IDAT", deflateSync(pixels)),
    chunk("IEND"),
  ]);
}

export function accountFixture() {
  let app: FastifyInstance;
  let db: AccountStore;
  let owner: string;
  let listener: ManagedAccount;
  let listenerCookie: string;
  let catalog: LibraryCatalog;
  let setupDirectory: string;
  async function login(username: string, password: string) {
    return app.inject({ method: "POST", url: "/api/setup/login", payload: { username, password } });
  }

  function cookie(response: { headers: Record<string, unknown> }): string {
    return String(response.headers["set-cookie"] ?? "").split(";")[0] ?? "";
  }

  beforeEach(async () => {
    vi.spyOn(config, "embyUrl", "get").mockReturnValue("http://emby.test");
    vi.spyOn(config, "mediaServerId", "get").mockReturnValue("test-server");
    // Legacy digests are upgraded on sign-in. Keep the actual atomic write,
    // but give each test its own writable store instead of using /config.
    setupDirectory = await mkdtemp(join(tmpdir(), "hearalong-account-routes-"));
    const store = new SetupStore(setupDirectory);
    vi.spyOn(store, "applyRuntime").mockImplementation(() => undefined);
    store.configuration.setup.completed = true;
    store.configuration.owner.name = "Test Owner";
    store.configuration.emby.url = "http://private-media.example";
    store.configuration.emby.serverId = "test-server";
    store.configuration.access.userId = "library-owner";
    const ownerDigest = hashSecret(ownerPassword);
    store.secrets.ownerPasswordHash = ownerDigest.hash;
    store.secrets.ownerPasswordSalt = ownerDigest.salt;
    db = new AccountStore(":memory:");
    db.savePreferences(OWNER_ID, { nextEpisodeBehavior: "stop", primaryLanguage: "spa" });
    listener = db.create(
      "Separate Login",
      "listener",
      { ...grant, grantSource: embyConnection().grantSource },
      hashSecret(listenerPassword),
    );
    app = Fastify();
    const auth = new SetupAuth(store, db);
    registerSecurityAudit(app, auth);
    registerAccessPolicy(app, auth, () => true);
    registerSetupRoutes(app, store, auth);
    registerAccountRoutes(app, store, auth);
    app.post("/api/session/:id/control", async () => ({ control: true }));
    app.post("/api/session/:id/prepare", async () => ({ prepare: true }));
    catalog = new LibraryCatalog(":memory:", {
      loadItems: async () => [
        {
          Id: "allowed",
          Name: "Allowed title",
          Type: "Movie",
          Path: "/media/allowed.mkv",
          MediaSources: [{ MediaStreams: [{ Index: 0, Type: "Audio", Language: "eng" }] }],
        },
        {
          Id: "restricted",
          Name: "Restricted title",
          Type: "Episode",
          Path: "/media/restricted.mkv",
          MediaSources: [
            { MediaStreams: ["eng", "fra"].map((Language, Index) => ({ Index, Type: "Audio", Language })) },
          ],
        },
      ],
      resolveCompanion: async path => {
        const language = path.endsWith("allowed.mkv") ? "spa" : "jpn";
        return {
          available: true,
          reason: null,
          path: null,
          streamTitle: null,
          streamIndex: 1,
          streams: [{ index: 1, label: language, language, audioDescription: true }],
        };
      },
    });
    await catalog.refresh();
    registerLibraryRoutes(app, catalog, auth);
    app.get("/api/audio/files/:filename", async () => "cached audio");
    const ownerLogin = await login("Test Owner", ownerPassword);
    expect(ownerLogin.statusCode).toBe(204);
    owner = cookie(ownerLogin);
    const listenerLogin = await login("separate login", listenerPassword);
    expect(listenerLogin.statusCode).toBe(204);
    listenerCookie = cookie(listenerLogin);
    expect(owner).toContain("hearalong_owner=");
    expect(listenerCookie).toContain("hearalong_owner=");
  });

  afterEach(async () => {
    await app.close();
    catalog.close();
    db.close();
    await rm(setupDirectory, { recursive: true, force: true });
    vi.clearAllMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  return {
    login,
    cookie,
    get app() {
      return app;
    },
    get db() {
      return db;
    },
    get owner() {
      return owner;
    },
    get listenerCookie() {
      return listenerCookie;
    },
    get listener() {
      return listener;
    },
    get setupDirectory() {
      return setupDirectory;
    },
    get catalog() {
      return catalog;
    },
  };
}
