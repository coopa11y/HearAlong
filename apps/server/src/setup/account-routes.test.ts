import Fastify, { type FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ManagedAccount } from "@hearalong/shared";
import { sessionAllowedFor } from "../emby.js";
import { currentStatus } from "../status.js";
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
    devices: [{ id: "shared", name: "Shared TV", shareable: true }, { id: "unstable", name: "Old client" }],
    libraries: [], serverName: "A test server", serverId: "test-server",
  }),
}));
vi.mock("../status.js", () => ({ currentStatus: vi.fn() }));

const grant = { embyUserId: "emby-one", embyDeviceId: null };
const ownerPassword = randomBytes(24).toString("base64url");
const listenerPassword = randomBytes(24).toString("base64url");

function profilePng(pixel: number, size = 128, scanRows = 128) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = (size * 4) + 1;
  const pixels = Buffer.alloc(stride * scanRows);
  pixels[1] = pixel;
  function chunk(type: string, data = Buffer.alloc(0)) {
    const bytes = Buffer.concat([Buffer.alloc(4), Buffer.from(type), data, Buffer.alloc(4)]);
    bytes.writeUInt32BE(data.length, 0);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header),
    chunk("tEXt", Buffer.from("Description\0Original profile metadata")), chunk("IDAT", deflateSync(pixels)), chunk("IEND")]);
}

describe("HearAlong account boundaries", () => {
  let app: FastifyInstance;
  let db: AccountStore;
  let owner: string;
  let listener: ManagedAccount;
  let listenerCookie: string;
  let catalog: LibraryCatalog;
  let setupDirectory: string;

  it.each([true, false])("keeps newly issued sessions at the cap (old remembered=%s)", async remembered => {
    const now = Date.now();
    const ownerSessionId = db.session(owner.split("=")[1]!)!.accountId;
    db.issueSession(ownerSessionId, now - 1);
    const previous = Array.from({ length: 20 }, () => db.issueSession(ownerSessionId, now + (remembered ? 30 : 1) * 86_400_000, remembered));
    const result = await app.inject({ method: "POST", url: "/api/setup/login",
      payload: { username: "Test Owner", password: ownerPassword, remember: !remembered } });
    expect(result.statusCode).toBe(204);
    expect((await app.inject({ url: "/api/preferences/playback", headers: { cookie: cookie(result) } })).statusCode).toBe(200);
    expect(db.session(previous[0]!)).toBeNull();
    expect(db.session(previous[1]!)).toMatchObject({ remembered });
    expect((await app.inject({ url: "/api/preferences/playback", headers: { cookie: listenerCookie } })).statusCode).toBe(200);
  });

  it("registers only the current setup and preference API paths", () => {
    expect(app.hasRoute({ method: "POST", url: "/api/setup/media-server" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/setup/companion-audio" })).toBe(true);
    expect(app.hasRoute({ method: "GET", url: "/api/setup/companion-audio/status" })).toBe(true);
    expect(app.hasRoute({ method: "POST", url: "/api/preferences/playback" })).toBe(true);
    for (const url of ["/api/setup/emby", "/api/setup/audio-description", "/api/setup/playback"]) {
      expect(app.hasRoute({ method: "POST", url })).toBe(false);
    }
  });

  it("allows only the owner to view or manage plugin policy", async () => {
    expect((await app.inject({ url: "/api/setup/plugins", headers: { cookie: owner } })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/setup/plugins", headers: { cookie: listenerCookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: "/api/setup/plugins/arr", headers: { cookie: listenerCookie },
      payload: { enabled: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: "PUT", url: "/api/setup/plugins/unknown", headers: { cookie: owner },
      payload: { enabled: true } })).statusCode).toBe(400);
  });

  it("stores only bounded, metadata-free profile pictures and isolates them by signed-in account", async () => {
    const url = "/api/account/avatar";
    const ownerHeaders = { cookie: owner };
    const listenerHeaders = { cookie: listenerCookie };
    const upload = (headers: Record<string, string>, png: Buffer) => app.inject({
      method: "PUT", url, headers, payload: { png: png.toString("base64") },
    });
    expect((await app.inject(url)).statusCode).toBe(401);
    expect((await upload({}, profilePng(1))).statusCode).toBe(401);
    expect((await upload({ ...ownerHeaders, origin: "https://other.test" }, profilePng(1))).statusCode).toBe(403);
    expect((await upload(ownerHeaders, Buffer.from("<svg/>"))).statusCode).toBe(400);
    expect((await upload(ownerHeaders, profilePng(1, 129))).statusCode).toBe(400);
    expect((await upload(ownerHeaders, profilePng(1, 128, 512))).statusCode).toBe(400);
    expect((await upload(ownerHeaders, Buffer.alloc(100_000))).statusCode).toBe(413);
    const save = await upload(ownerHeaders, profilePng(1));
    expect(save.statusCode).toBe(200);
    const ownerAvatar = await app.inject({ url, headers: ownerHeaders });
    expect(ownerAvatar.headers).toMatchObject({ "content-type": "image/png", "cache-control": "private, no-store",
      "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" });
    expect(ownerAvatar.rawPayload.includes(Buffer.from("tEXt"))).toBe(false);
    expect((await app.inject({ url: url + "?accountId=owner", headers: listenerHeaders })).statusCode).toBe(404);
    expect((await upload(listenerHeaders, profilePng(2))).statusCode).toBe(200);
    const listenerAvatar = await app.inject({ url: url + "?accountId=owner", headers: listenerHeaders });
    expect(listenerAvatar.statusCode).toBe(200);
    expect(listenerAvatar.rawPayload).not.toEqual(ownerAvatar.rawPayload);
    const status = (await app.inject({ url: "/api/setup/status", headers: ownerHeaders })).json();
    expect(status.account.avatarVersion).toBe(save.json().version);
    expect((await app.inject({ method: "DELETE", url, headers: ownerHeaders })).statusCode).toBe(204);
    expect((await app.inject({ url, headers: ownerHeaders })).statusCode).toBe(404);
    expect((await app.inject({ url, headers: listenerHeaders })).rawPayload).toEqual(listenerAvatar.rawPayload);
  });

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
    listener = db.create("Separate Login", "listener", { ...grant, grantSource: embyConnection().grantSource }, hashSecret(listenerPassword));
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
        { Id: "allowed", Name: "Allowed title", Type: "Movie", Path: "/media/allowed.mkv",
          MediaSources: [{ MediaStreams: [{ Index: 0, Type: "Audio", Language: "eng" }] }] },
        { Id: "restricted", Name: "Restricted title", Type: "Episode", Path: "/media/restricted.mkv",
          MediaSources: [{ MediaStreams: ["eng", "fra"].map((Language, Index) => ({ Index, Type: "Audio", Language })) }] },
      ],
      resolveCompanion: async (path) => {
        const language = path.endsWith("allowed.mkv") ? "spa" : "jpn";
        return { available: true, reason: null, path: null, streamTitle: null, streamIndex: 1,
          streams: [{ index: 1, label: language, language, audioDescription: true }] };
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
    await app.close(); catalog.close(); db.close();
    await rm(setupDirectory, { recursive: true, force: true });
    vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  });

  it("does not expose server settings, the owner catalog, TV commands, or cached audio to listeners", async () => {
    const status = (await app.inject({ url: "/api/setup/status", headers: { cookie: listenerCookie } })).json();
    expect(status.account).toEqual({ id: listener.id, username: "Separate Login", role: "listener", owner: false, canBrowse: true });
    expect(status.draft.emby.url).toBe("");
    for (const [method, url] of [
      ["GET", "/api/admin/accounts"], ["POST", "/api/library/refresh"], ["GET", "/api/audio/files/known.m4a"],
      ["GET", "/api/setup/media-server/options"], ["POST", "/api/session/known/control"], ["POST", "/api/session/known/prepare"],
      ["GET", "/api/setup/companion-inventory"], ["PUT", "/api/setup/companion-inventory"],
      ["GET", "/api/setup/arr-connections"], ["PUT", "/api/setup/arr-connections"], ["POST", "/api/setup/arr-connections/test"],
      ["GET", "/api/setup/companion-search"], ["POST", "/api/setup/companion-search"],
    ] as const) {
      const denied = await app.inject({ method, url, headers: { cookie: listenerCookie } });
      expect(denied.statusCode, url).toBe(403);
    }
    expect((await app.inject({ url: "/api/admin/accounts" })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/library", headers: { cookie: owner } })).statusCode).toBe(200);
  });

  it("requires an account to read or change playback preferences", async () => {
    const url = "/api/preferences/playback";
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url, payload: { primaryLanguage: "fra" } })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: { cookie: owner } })).json()).toMatchObject({ primaryLanguage: "spa" });
  });

  it("saves companion preferences per account, preserves them on partial writes, and clears them explicitly", async () => {
    const url = "/api/preferences/playback";
    const get = async (cookie: string) => (await app.inject({ url, headers: { cookie } })).json();
    const save = (cookie: string, payload: object) => app.inject({ method: "POST", url, headers: { cookie }, payload });
    const first = await save(owner, { primaryLanguage: "es", companionLanguage: "en", companionTrackType: "description" });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({ primaryLanguage: "es", companionLanguage: "en", companionTrackType: "description" });
    expect(await get(listenerCookie)).not.toHaveProperty("companionLanguage");
    expect((await save(listenerCookie, { companionLanguage: "pt-br", companionTrackType: "standard" })).statusCode).toBe(200);
    expect((await save(owner, { nextEpisodeBehavior: "ask" })).statusCode).toBe(200);
    expect(await get(owner)).toMatchObject({ companionLanguage: "en", companionTrackType: "description", nextEpisodeBehavior: "ask" });
    expect((await save(owner, { companionTrackType: "unknown" })).statusCode).toBe(400);
    expect((await save(owner, { companionLanguage: "English description" })).statusCode).toBe(400);
    expect(await get(owner)).toMatchObject({ companionLanguage: "en", companionTrackType: "description" });
    expect((await save(owner, { companionLanguage: "", companionTrackType: "any" })).statusCode).toBe(200);
    expect(await get(owner)).toEqual({ primaryLanguage: "es", nextEpisodeBehavior: "ask" });
    expect(await get(listenerCookie)).toMatchObject({ companionLanguage: "pt-br", companionTrackType: "standard" });
  });

  it("attributes successful sign-ins to the verified account, not the previous session", async () => {
    expect(db.recentSecurityEvents().slice(0, 2)).toMatchObject([
      { action: "sign-in", actor: listener.id, target: listener.id, status: 204 },
      { action: "sign-in", actor: OWNER_ID, target: OWNER_ID, status: 204 },
    ]);
    const results = [];
    for (const password of ["fixture-invalid-password", listenerPassword]) {
      results.push(await app.inject({
        method: "POST", url: "/api/setup/login", headers: { cookie: owner },
        payload: { username: listener.username, password },
      }));
    }
    expect(results.map(result => result.statusCode)).toEqual([401, 204]);
    expect(db.recentSecurityEvents().slice(0, 2)).toMatchObject([
      { action: "sign-in", actor: listener.id, target: listener.id, status: 204 },
      { action: "sign-in", actor: null, target: null, status: 401 },
    ]);
    expect(JSON.stringify(db.recentSecurityEvents())).not.toContain(listenerPassword);
  });

  it("requires owner confirmation to reset an administrator and records both decisions without credentials", async () => {
    const target = db.create("Fixture administrator", "admin", { embyUserId: null, embyDeviceId: null }, hashSecret("old-fixture-password"));
    const targetUrl = "/api/admin/accounts/" + target.id;
    const payload = { password: "new-administrator-fixture-password" };
    const headers = { cookie: owner };
    expect((await app.inject({ method: "PATCH", url: targetUrl, headers, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: "PATCH", url: targetUrl, headers, payload: { ...payload, currentOwnerPassword: ownerPassword } })).statusCode).toBe(200);
    const events = db.recentSecurityEvents().filter((row) => row.action === "reset-managed-password");
    expect(events).toEqual([
      expect.objectContaining({ actor: "owner", target: target.id, status: 200 }),
      expect.objectContaining({ actor: "owner", target: target.id, status: 403 }),
    ]);
    expect(JSON.stringify(events)).not.toContain(payload.password);
    expect(JSON.stringify(events)).not.toContain(ownerPassword);
  });

  it("scopes titles, filters, counts and artwork without retaining old grants", async () => {
    let visible = [{ Id: "allowed" }];
    let embyStatus = 200;
    let disabled = false;
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === "/emby/System/Info") return Response.json({ Id: "test-server" });
      if (url.pathname === "/emby/Users/emby-one") return Response.json({ Id: "emby-one", Policy: { IsDisabled: disabled } }, { status: embyStatus });
      if (url.pathname === "/emby/Users/emby-one/Items") return Response.json({ Items: visible, TotalRecordCount: visible.length });
      if (url.pathname === "/emby/Items/allowed/Images/Primary") return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/png" } });
      throw new Error("Unexpected Emby endpoint.");
    });
    vi.stubGlobal("fetch", fetcher);
    db.savePreferences(listener.id, { primaryLanguage: "eng", nextEpisodeBehavior: "stop" });
    const browse = (url: string, token = listenerCookie) => app.inject({ url, headers: { cookie: token } });
    const admin = (await browse("/api/library?primaryLanguage=en", owner)).json();
    expect(admin.total).toBe(2);
    const response = await browse("/api/library?trackType=description&accountId=owner&userId=library-owner");
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toMatchObject({
      total: 1, mediaTypeCounts: { movies: 1, episodes: 0 }, items: [{ id: "emby:allowed" }],
      primaryLanguages: [{ value: "en" }], companionLanguages: [{ value: "es" }], contentTypes: [{ value: "movie" }],
    });
    expect((await browse("/api/library?search=restricted")).json().total).toBe(0);
    expect((await browse("/api/library?primaryLanguage=ja")).json().total).toBe(0);
    expect((await browse("/api/library?primaryLanguage=*")).json()).toMatchObject({
      total: 1, items: [{ id: "emby:allowed" }], companionLanguages: [{ value: "es" }],
    });
    expect((await browse("/api/library?primaryLanguage=*&search=restricted")).json().total).toBe(0);
    expect((await browse("/api/library?companion=ja")).json().total).toBe(0);
    expect((await browse("/api/library/artwork/emby%3Aallowed")).statusCode).toBe(200);
    expect((await browse("/api/library/artwork/emby%3Arestricted")).statusCode).toBe(404);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/Items/restricted/Images"))).toBe(false);

    visible = [];
    const revoked = (await browse("/api/library")).json();
    expect(revoked).toMatchObject({ total: 0, items: [], primaryLanguages: [], companionLanguages: [], contentTypes: [] });
    expect(revoked.scopeRevision).not.toBe(response.json().scopeRevision);
    expect((await browse("/api/library/artwork/emby%3Aallowed")).statusCode).toBe(404);
    disabled = true;
    expect((await browse("/api/library")).statusCode).toBe(503);
    disabled = false;
    embyStatus = 503;
    expect((await browse("/api/library")).statusCode).toBe(503);
  });

  it("does not grant catalog or artwork access to a device-only listener", async () => {
    db.create("Device Listener", "listener", { embyUserId: null, embyDeviceId: "shared" }, hashSecret(listenerPassword));
    const token = cookie(await login("Device Listener", listenerPassword));
    const headers = { cookie: token };
    expect((await app.inject({ url: "/api/setup/status", headers })).json().account.canBrowse).toBe(false);
    for (const url of ["/api/library", "/api/library?primaryLanguage=*", "/api/library/artwork/emby%3Aallowed"]) {
      expect((await app.inject({ url, headers })).statusCode).toBe(403);
    }
  });

  it("does not carry an Emby grant across providers and relinks without losing preferences", async () => {
    db.savePreferences(listener.id, { primaryLanguage: "spa", nextEpisodeBehavior: "ask" });
    vi.spyOn(config, "mediaProvider", "get").mockReturnValue("jellyfin");
    const headers = { cookie: listenerCookie };
    expect((await app.inject({ url: "/api/setup/status", headers })).json().account.canBrowse).toBe(false);
    expect((await app.inject({ url: "/api/library", headers })).statusCode).toBe(403);
    const url = `/api/admin/accounts/${listener.id}/grant`;
    expect((await app.inject({ method: "PUT", url, headers, payload: { embyUserId: "emby-one" } })).statusCode).toBe(403);
    const relink = await app.inject({ method: "PUT", url, headers: { cookie: owner }, payload: { embyUserId: "emby-one" } });
    expect(relink.json()).toMatchObject({ id: listener.id, needsRelink: false });
    expect(relink.json()).not.toHaveProperty("grantSource");
    expect((await app.inject({ url: "/api/account/history", headers })).statusCode).toBe(401);
    const newCookie = cookie(await login(listener.username, listenerPassword));
    expect((await app.inject({ url: "/api/setup/status", headers: { cookie: newCookie } })).json()).toMatchObject({
      account: { canBrowse: true },
      draft: { playback: { primaryLanguage: "spa", nextEpisodeBehavior: "ask" } },
    });
  });

  it("denies unbound grants even on the original provider", async () => {
    db.create("Legacy Listener", "listener", grant, hashSecret(listenerPassword));
    const headers = { cookie: cookie(await login("Legacy Listener", listenerPassword)) };
    expect((await app.inject({ url: "/api/setup/status", headers })).json().account.canBrowse).toBe(false);
    expect((await app.inject({ url: "/api/library", headers })).statusCode).toBe(403);
    expect(sessionAllowedFor(db.list().find((row) => row.username === "Legacy Listener")!, { Id: "session", UserId: "emby-one" })).toBe(false);
  });

  it("requires the owner's current password before replacing an existing owner", async () => {
    const authHeaders = { cookie: owner };
    for (const currentPassword of [undefined, "wrong-password"]) {
      const result = await app.inject({ method: "POST", url: "/api/setup/security", headers: authHeaders,
        payload: { currentPassword, ownerName: "Replacement", password: "new-fixture-password" } });
      expect(result.statusCode).toBe(403);
      expect((await app.inject({ url: "/api/setup/status", headers: authHeaders })).json().account.username).toBe("Test Owner");
    }
    const rotated = await app.inject({ method: "POST", url: "/api/setup/security", headers: authHeaders,
      payload: { currentPassword: ownerPassword, ownerName: "Replacement", password: "new-fixture-password" } });
    expect(rotated.statusCode).toBe(200);
    expect((await app.inject({ url: "/api/setup/status", headers: authHeaders })).json().locked).toBe(true);
    expect((await login("Test Owner", ownerPassword)).statusCode).toBe(401);
    expect((await login("Replacement", "new-fixture-password")).statusCode).toBe(204);
  });

  it("isolates personal preferences and history even if a request sends another account ID", async () => {
    db.record(OWNER_ID, { itemId: "private", title: "Owner history", subtitle: null });
    db.record(listener.id, { itemId: "listener", title: "Listener history", subtitle: null });
    const prefs = await app.inject({ method: "POST", url: "/api/preferences/playback", headers: { cookie: listenerCookie },
      payload: { accountId: OWNER_ID, nextEpisodeBehavior: "ask", primaryLanguage: "fra" } });
    expect(prefs.json()).toEqual({ nextEpisodeBehavior: "ask", primaryLanguage: "fra" });
    expect((await app.inject({ url: "/api/preferences/playback", headers: { cookie: owner } })).json())
      .toEqual({ nextEpisodeBehavior: "stop", primaryLanguage: "spa" });
    expect((await app.inject({ url: "/api/account/history?accountId=owner", headers: { cookie: listenerCookie } })).json())
      .toMatchObject([{ title: "Listener history" }]);
    expect((await app.inject({ method: "DELETE", url: "/api/account/history", headers: { cookie: listenerCookie } })).statusCode).toBe(204);
    expect(db.history(OWNER_ID)).toHaveLength(1);
    expect(db.history(listener.id)).toEqual([]);
  });

  it("blocks cross-origin writes and revokes sessions on disable, reset, and logout", async () => {
    const action = (payload: object, headers: Record<string, string> = {}) => app.inject({
      method: "PATCH", url: `/api/admin/accounts/${listener.id}`, headers: { cookie: owner, ...headers }, payload,
    });
    expect((await action({ enabled: false }, { origin: "https://different.example" })).statusCode).toBe(403);
    expect((await action({ enabled: false })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/account/history", headers: { cookie: listenerCookie } })).statusCode).toBe(401);
    expect((await action({ enabled: true })).statusCode).toBe(200);
    const preReset = cookie(await login(listener.username, listenerPassword));
    expect((await action({ password: "different-fixture-password" })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/account/history", headers: { cookie: preReset } })).statusCode).toBe(401);
    const final = cookie(await login(listener.username, "different-fixture-password"));
    expect((await app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie: final } })).statusCode).toBe(204);
    expect((await app.inject({ url: "/api/account/history", headers: { cookie: final } })).statusCode).toBe(401);
  });

  it("uses one reset-only session until a temporary password is replaced, expires, or is superseded", async () => {
    const temporary = "first-fixture-temporary-password";
    const replacement = "second-fixture-temporary-password";
    const password = "personal-fixture-password";
    const change = (password: string, token = owner, extra: object = {}) => app.inject({
      method: "PATCH", url: `/api/admin/accounts/${listener.id}`, headers: { cookie: token }, payload: { password, ...extra },
    });
    const remembered = await app.inject({ method: "POST", url: "/api/setup/login",
      payload: { username: "Test Owner", password: ownerPassword, remember: true } });
    expect(String(remembered.headers["set-cookie"])).toContain("Max-Age=2592000");
    expect((await change(temporary, cookie(remembered))).statusCode).toBe(403);
    const changed = await change(temporary, cookie(remembered), { currentAdminPassword: ownerPassword, enabled: true });
    expect(changed.statusCode).toBe(200);
    const expiration = Date.parse(changed.json().temporaryPasswordExpiresAt);
    expect(expiration - Date.now()).toBeGreaterThan(23.99 * 60 * 60_000);
    expect(db.recentSecurityEvents().slice(0, 2)).toMatchObject([
      { action: "enable-managed-account", target: listener.id, status: 200 },
      { action: "reset-managed-password", target: listener.id, status: 200 },
    ]);
    const temporaryLogin = await login(listener.username, temporary);
    const first = { cookie: cookie(temporaryLogin) };
    expect(temporaryLogin.statusCode).toBe(204);
    expect(String(temporaryLogin.headers["set-cookie"])).not.toContain("Max-Age=");
    expect((await app.inject({ url: "/api/setup/status", headers: first })).json()).toMatchObject({ locked: true, passwordResetRequired: true });
    expect((await app.inject({ url: "/api/account/history", headers: first })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/library", headers: first })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/admin/accounts", headers: first })).statusCode).toBe(401);

    const secondChange = await change(replacement);
    expect(secondChange.statusCode).toBe(200);
    expect((await login(listener.username, temporary)).statusCode).toBe(401);
    const complete = (headers: { cookie: string }, password: string) => app.inject({
      method: "POST", url: "/api/account/complete-reset", headers, payload: { password },
    });
    expect((await complete(first, password)).statusCode).toBe(401);
    const second = { cookie: cookie(await login(listener.username, replacement)) };
    expect((await complete(second, replacement)).statusCode).toBe(400);
    expect((await complete(second, password)).statusCode).toBe(204);
    expect((await complete(second, password)).statusCode).toBe(401);
    expect((await login(listener.username, replacement)).statusCode).toBe(401);
    const personal = await login(listener.username, password);
    expect(personal.statusCode).toBe(204);
    expect((await app.inject({ url: "/api/account/history", headers: { cookie: cookie(personal) } })).statusCode).toBe(200);
    expect(JSON.stringify(db.recentSecurityEvents())).not.toContain(replacement);
    const expires = await change(temporary);
    expect(expires.statusCode).toBe(200);
    const time = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expires.json().temporaryPasswordExpiresAt) + 1);
    try { expect((await login(listener.username, temporary)).statusCode).toBe(401); }
    finally { time.mockRestore(); }
  });

  it("signs out other sessions of the active account, leaving this device and other accounts signed in", async () => {
    const other = cookie(await login(listener.username, listenerPassword));
    const headers = { cookie: listenerCookie };
    expect((await app.inject({ method: "POST", url: "/api/account/sign-out-others", headers })).statusCode).toBe(204);
    expect((await app.inject({ url: "/api/account/history", headers })).statusCode).toBe(200);
    expect((await app.inject({ url: "/api/account/history", headers: { cookie: other } })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/account/history", headers: { cookie: owner } })).statusCode).toBe(200);
  });

  it("commits only one claim to a normalized login during concurrent creation and owner rename", async () => {
    const headers = { cookie: owner };
    const [rename, create] = await Promise.all([
      app.inject({ method: "POST", url: "/api/setup/security", headers,
        payload: { ownerName: "Shared Name", currentPassword: ownerPassword, password: ownerPassword } }),
      app.inject({ method: "POST", url: "/api/admin/accounts", headers,
        payload: { username: "shared name", password: listenerPassword, role: "listener", embyUserId: "emby-one" } }),
    ]);
    expect(Number(rename.statusCode === 200) + Number(create.statusCode === 201)).toBe(1);
    if (rename.statusCode === 200) {
      expect(db.credentials("shared name")).toBeNull();
      expect((await login("Shared Name", ownerPassword)).statusCode).toBe(204);
    } else {
      expect((await login("Test Owner", ownerPassword)).statusCode).toBe(204);
      expect((await login("shared name", listenerPassword)).statusCode).toBe(204);
    }
  });

  it("creates independently named accounts and does not allow a delegated admin to add another admin", async () => {
    const create = (payload: object, token = owner) => app.inject({
      method: "POST", url: "/api/admin/accounts", headers: { cookie: token }, payload: { password: ownerPassword, ...payload },
    });
    expect((await create({ username: "Guest TV", role: "listener", embyDeviceId: "shared" })).statusCode).toBe(201);
    expect((await create({ username: "Unstable TV", role: "listener", embyDeviceId: "unstable" })).statusCode).toBe(400);
    expect((await create({ username: "SEPARATE LOGIN", role: "listener", embyUserId: "emby-one" })).statusCode).toBe(400);
    expect((await create({ username: "Second Admin", role: "admin" })).statusCode).toBe(403);
    expect((await create({ username: "Second Admin", role: "admin", currentOwnerPassword: ownerPassword })).statusCode).toBe(201);
    const delegated = cookie(await login("Second Admin", ownerPassword));
    expect((await create({ username: "Third Admin", role: "admin" }, delegated)).statusCode).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/setup/security", headers: { cookie: delegated }, payload: {} })).statusCode).toBe(403);
  });

  it("rejects a stable but blocked device in both grant paths without changing the original grant", async () => {
    vi.spyOn(config, "allowedPlaybackDevices", "get").mockReturnValue(new Set(["another"]));
    const headers = { cookie: owner };
    const options = (await app.inject({ url: "/api/setup/media-server/options", headers })).json();
    expect(options.devices).toMatchObject([{ id: "shared", shareable: true, listenerEligible: false }, { id: "unstable", listenerEligible: false }]);
    const grantUrl = "/api/admin/accounts/" + listener.id + "/grant";
    expect((await app.inject({ method: "PUT", url: grantUrl, headers, payload: { embyDeviceId: "shared" } })).statusCode).toBe(400);
    expect((await app.inject({ method: "POST", url: "/api/admin/accounts", headers, payload: {
      username: "Blocked", password: ownerPassword, role: "listener", embyDeviceId: "shared",
    } })).statusCode).toBe(400);
    expect(db.forMediaServer(listener, embyConnection().grantSource).embyUserId).toBe("emby-one");
    expect(db.credentials("Blocked")).toBeNull();
  });

  it("does not record an item if playback permissions changed while resolving the same server", async () => {
    const revision = vi.spyOn(config, "runtimeRevision", "get").mockReturnValue(1);
    vi.mocked(currentStatus).mockImplementationOnce(async () => {
      revision.mockReturnValue(2);
      return { status: { sessionId: "same", nowPlaying: { id: "same", title: "Old item" }, companionAudio: { available: true } } } as never;
    });
    const response = await app.inject({ method: "POST", url: "/api/account/history", headers: { cookie: listenerCookie },
      payload: { sessionId: "same", itemId: "same" } });
    expect(response.statusCode).toBe(409);
    expect(db.history(listener.id)).toEqual([]);
  });

  it("uses account-scoped playback when validating history writes", async () => {
    vi.mocked(currentStatus).mockResolvedValueOnce({ status: { sessionId: null } } as never);
    const response = await app.inject({ method: "POST", url: "/api/account/history", headers: { cookie: listenerCookie },
      payload: { sessionId: "other-session", itemId: "other-item", title: "fabricated" } });
    expect(response.statusCode).toBe(409);
    expect(currentStatus).toHaveBeenCalledWith("other-session", expect.objectContaining({ id: listener.id, embyUserId: "emby-one" }));
    expect(db.history(listener.id)).toEqual([]);
    expect(sessionAllowedFor(listener, { Id: "other", UserId: "emby-two", DeviceId: "shared" })).toBe(false);
    expect(sessionAllowedFor(listener, { Id: "mine", UserId: "emby-one", DeviceId: "another-tv" })).toBe(true);
    expect(sessionAllowedFor({ ...listener, embyUserId: null, embyDeviceId: "shared" }, { Id: "other", UserId: "emby-two", DeviceId: "shared" })).toBe(true);
  });
});
