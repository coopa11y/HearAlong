import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerAccessPolicy } from "./account-routes.js";
import { AccountStore } from "./accounts.js";
import { registerArrSettingsRoutes } from "./arr-settings-routes.js";
import { SetupAuth } from "./auth.js";
import { SetupStore } from "./store.js";

let app: FastifyInstance;
let root: string;
let accounts: AccountStore;
let auth: SetupAuth;
let admin: { cookie: string };
let beforeCommit: () => void;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hearalong-arr-roles-"));
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", undefined);
  vi.stubEnv("HEARALONG_ARR_SETTINGS_DIR", undefined);
  vi.stubEnv("HEARALONG_ARR_STATE_PATH", undefined);
  vi.stubEnv("HEARALONG_INVENTORY_POLICY_FILE", join(root, "inventory.json"));
  vi.stubEnv("HEARALONG_INVENTORY_DB", join(root, "inventory.sqlite"));
  vi.stubEnv("HEARALONG_COMPANION_SEARCH_REQUEST_DB", join(root, "requests.sqlite"));
  vi.stubEnv("HEARALONG_COMPANION_SEARCH", "1");
  vi.stubEnv("HEARALONG_UI_COMPANION_SEARCH", "1");
  accounts = new AccountStore(":memory:");
  auth = new SetupAuth(new SetupStore(root), accounts);
  const user = accounts.create(
    "Fixture admin",
    "admin",
    { embyUserId: null, embyDeviceId: null },
    { hash: "fixture", salt: "fixture" },
  );
  admin = { cookie: "hearalong_owner=" + accounts.issueSession(user.id, Date.now() + 60_000) };
  app = Fastify();
  beforeCommit = () => {};
  registerAccessPolicy(app, auth, () => true);
  registerArrSettingsRoutes(app, auth, () => {
    beforeCommit();
    return () => {};
  });
});

afterEach(async () => {
  await app.close();
  accounts.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("denies delegated administrators all owner-only Arr management routes", async () => {
  for (const [method, path] of [
    ["GET", "arr-connections"],
    ["PUT", "arr-connections"],
    ["POST", "arr-connections/test"],
    ["DELETE", "arr-connections/01234567-89ab-4cde-8f01-23456789abcd"],
    ["GET", "companion-sync"],
    ["PUT", "companion-sync"],
    ["GET", "companion-sync/issues"],
    ["PUT", "companion-inventory"],
  ] as const) {
    const response = await app.inject({ method, url: "/api/setup/" + path, headers: admin });
    expect(response.statusCode, method + " " + path).toBe(403);
    expect(response.json().error).toContain("owner");
  }
});

it("allows an owner to manage inventory but rechecks ownership before publication", async () => {
  const account = vi.spyOn(auth, "account").mockReturnValue({ ...auth.owner(), enabled: true });
  const url = "/api/setup/companion-inventory";
  const original = { ongoing: true, backfill: false };
  expect((await app.inject({ method: "PUT", url, payload: original })).statusCode).toBe(200);
  expect((await app.inject("/api/setup/arr-connections")).statusCode).toBe(200);
  beforeCommit = () => {
    account.mockRestore();
  };
  const denied = await app.inject({ method: "PUT", url, headers: admin, payload: { ongoing: true, backfill: true } });
  expect(denied.statusCode).toBe(400);
  expect((await app.inject({ url, headers: admin })).json().options).toEqual(original);
});

it("keeps inventory, one-off searches and schedule status available to delegated admins", async () => {
  const inventory = new DatabaseSync(join(root, "inventory.sqlite"));
  const requests = new DatabaseSync(join(root, "requests.sqlite"));
  try {
    inventory.exec(`CREATE TABLE inventory(identity TEXT PRIMARY KEY, state TEXT, ongoing INTEGER, backfill INTEGER);
      INSERT INTO inventory VALUES('tmdb:42','missing',1,0)`);
    requests.exec(`CREATE TABLE search_meta(key TEXT PRIMARY KEY, value INTEGER);
      CREATE TABLE search_requests(identity TEXT PRIMARY KEY,phase TEXT,created INTEGER,updated INTEGER,binding_pin TEXT);
      CREATE TABLE search_bindings(kind TEXT PRIMARY KEY,pin TEXT);
      INSERT INTO search_bindings VALUES('movie','${"a".repeat(64)}')`);
    requests.prepare("INSERT INTO search_meta VALUES ('heartbeat',?)").run(Math.floor(Date.now() / 1000));
    const page = await app.inject({ url: "/api/setup/companion-inventory?mode=ongoing", headers: admin });
    expect(page.json().findings).toEqual([{ identity: "tmdb:42", state: "missing" }]);
    expect((await app.inject({ url: "/api/setup/search-schedule", headers: admin })).statusCode).toBe(200);
    const url = "/api/setup/companion-search";
    const payload = { identity: "tmdb:42", confirmed: true };
    expect((await app.inject({ method: "POST", url, headers: admin, payload })).statusCode).toBe(202);
    expect((await app.inject({ url, headers: admin })).json().requests).toEqual([
      { identity: "tmdb:42", phase: "queued" },
    ]);
  } finally {
    requests.close();
    inventory.close();
  }
});
