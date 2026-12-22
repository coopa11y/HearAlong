import Fastify from "fastify";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { registerAccessPolicy } from "./account-routes.js";
import { AccountStore } from "./accounts.js";
import { SetupAuth } from "./auth.js";
import { issueId } from "./preparation-status.js";
import { registerSetupRoutes } from "./routes.js";
import { SetupService } from "./service.js";
import { SetupStore } from "./store.js";

const logger = { info() {}, warn() {} };
const preferences = { minimumConfidence: 0.96, preparationTrack: { language: "spa", kind: "standard" } };
const policy = "/api/setup/plugins/preparation/settings";
const sources = "/api/setup/companion-audio";
const ending = sources + "/endings/default";
const retry = sources + "/issues/" + issueId("/title.mkv") + "/retry";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "hearalong-worker-sync-"));
  roots.push(root);
  const workerFile = join(root, "worker.json");
  const state = join(root, "state.json");
  const pulse = join(root, "plugin-heartbeat.json");
  const plugins = join(root, "plugins.json");
  const installationId = "a".repeat(32);
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", plugins);
  vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", state);
  vi.stubEnv("HEARALONG_ENDING_POLICY_PATH", join(root, "endings.json"));
  vi.stubEnv("HEARALONG_PREPARATION_CONTROL_PATH", join(root, "queue"));
  vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", workerFile);
  const store = new SetupStore(join(root, "config"));
  await store.initialize(logger);
  const password = randomBytes(24).toString("hex");
  await new SetupService(store).security("Owner", password);
  await writeFile(plugins, JSON.stringify({ version: 1, installationId, enabled: { preparation: true, arr: false } }));
  await writeFile(state, JSON.stringify({ records: { "/title.mkv": { reviewRequired: true } } }));
  const heartbeat = (online: boolean) =>
    writeFile(
      pulse,
      JSON.stringify({
        version: 1,
        capability: "preparation",
        id: "hearalong.preparation",
        timestamp: Date.now() - (online ? 0 : 60_000),
        policyMode: "managed",
        installationId,
      }),
    );
  await heartbeat(true);

  const db = new AccountStore(":memory:");
  const session = (role: "admin" | "listener") => {
    const account = db.create(
      "Fixture " + role,
      role,
      { embyUserId: null, embyDeviceId: null },
      { hash: "fixture", salt: "fixture" },
    );
    return "hearalong_owner=" + db.issueSession(account.id, Date.now() + 60_000);
  };
  const app = Fastify();
  const auth = new SetupAuth(store, db);
  registerAccessPolicy(app, auth, () => true);
  registerSetupRoutes(app, store, auth);
  app.addHook("onClose", async () => db.close());
  const login = await app.inject({ method: "POST", url: "/api/setup/login", payload: { username: "Owner", password } });
  expect(login.statusCode).toBe(204);
  const owner = String(login.headers["set-cookie"]).split(";")[0]!;
  const send = (cookie: string, url: string, payload = {} as Record<string, unknown>) =>
    app.inject({ url, method: url === sources || url === retry ? "POST" : "PUT", headers: { cookie }, payload });
  return { app, store, heartbeat, owner, admin: session("admin"), listener: session("listener"), send, workerFile };
}

it("only lets the owner page ending titles for a connected and enabled preparation plugin", async () => {
  const { app, heartbeat, owner, admin, listener, send } = await fixture();
  try {
    const search = (cookie: string, offset = 0) =>
      app.inject({
        method: "POST",
        url: sources + "/endings/search",
        headers: { cookie },
        payload: { filter: "title", offset },
      });
    const result = await search(owner);
    expect(result.statusCode).toBe(200);
    expect(result.json().titles).toHaveLength(1);
    expect(result.headers["cache-control"]).toBe("no-store");
    expect((await search(owner, 1)).statusCode).toBe(400);
    expect((await search(admin)).statusCode).toBe(403);
    expect((await search(listener)).statusCode).toBe(403);
    await heartbeat(false);
    expect((await search(owner)).statusCode).toBe(409);
    await heartbeat(true);
    expect((await send(owner, "/api/setup/plugins/preparation", { enabled: false })).statusCode).toBe(200);
    expect((await search(owner)).statusCode).toBe(409);
  } finally {
    await app.close();
  }
});

it("separates owner policy, admin retries and ordinary source edits across roles and plugin outages", async () => {
  const { app, store, heartbeat, owner, admin, listener, send, workerFile } = await fixture();
  try {
    const rule = { rule: { mode: "percentage", value: 92 } };
    const edit = {
      source: "embedded",
      minimumConfidence: 0.72,
      processingDevice: "cuda",
      preparationTrack: { language: "eng", kind: "description" },
    };
    expect((await send(owner, policy, preferences)).statusCode).toBe(200);
    const published = await readFile(workerFile, "utf8");
    for (const online of [true, false]) {
      await heartbeat(online);
      expect((await send(owner, ending, rule)).statusCode).toBe(online ? 204 : 409);
      expect((await send(owner, policy, preferences)).statusCode).toBe(online ? 200 : 409);
      expect((await send(admin, ending, rule)).statusCode).toBe(403);
      expect((await send(admin, policy, preferences)).statusCode).toBe(403);
      for (const authorized of [admin, owner]) {
        const saved = await send(authorized, sources, edit);
        expect(saved.statusCode).toBe(200);
        expect(saved.json().draft.companionAudio).toMatchObject({ ...preferences, processingDevice: "cpu" });
        expect((await send(authorized, retry)).statusCode).toBe(online ? 202 : 409);
      }
      for (const [cookie, denied] of [
        [listener, 403],
        ["", 401],
      ] as const) {
        for (const url of [sources, ending, policy, retry])
          expect((await send(cookie, url, edit)).statusCode).toBe(denied);
      }
    }
    const reopened = new SetupStore(store.root);
    await reopened.initialize(logger);
    expect(reopened.configuration.companionAudio).toMatchObject(preferences);
    expect(await readFile(workerFile, "utf8")).toBe(published);
  } finally {
    await app.close();
  }
});

it("rejects a missing managed policy target without claiming adoption or blocking unrelated configurations", async () => {
  const { app, store, owner, admin, send, workerFile } = await fixture();
  try {
    const generation = store.configuration.generation;
    const original = await readFile(workerFile, "utf8");
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", undefined);
    const denied = await send(owner, policy, preferences);
    expect(denied.statusCode).toBe(409);
    expect(denied.json().error).toContain("HEARALONG_WORKER_POLICY_FILE");
    expect((await send(admin, retry)).statusCode).toBe(409);
    expect(store.configuration.generation).toBe(generation);
    expect(await readFile(workerFile, "utf8")).toBe(original);
    expect((await send(admin, sources, { source: "embedded" })).statusCode).toBe(200);
    const reopened = new SetupStore(store.root);
    await reopened.initialize(logger);
    expect(reopened.workerPolicyPending).toBe(true);
    expect(reopened.configuration.companionAudio.minimumConfidence).toBe(0.9);
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", workerFile);
    await reopened.reconcileWorkerPolicy();
    expect(reopened.workerPolicyPending).toBe(false);
    expect(await readFile(workerFile, "utf8")).toBe(original);

    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", "");
    expect((await send(owner, "/api/setup/plugins/preparation", { enabled: false })).statusCode).toBe(200);
    await reopened.reconcileWorkerPolicy();
    expect(reopened.workerPolicyPending).toBe(false);
    vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", undefined);
    await reopened.reconcileWorkerPolicy();
    expect(reopened.workerPolicyPending).toBe(false);
  } finally {
    await app.close();
  }
});

it("acknowledges a durable local save even if the worker file cannot be published, then reconciles exactly once", async () => {
  const { app, store, owner, admin, send, workerFile } = await fixture();
  try {
    const blocked = join(store.root, "blocked");
    await mkdir(blocked);
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", blocked);
    const before = await readFile(workerFile, "utf8");
    const saved = await send(owner, policy, preferences);
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ workerPolicyPending: true, draft: { companionAudio: preferences } });
    expect((await send(admin, retry)).statusCode).toBe(409);
    const reopened = new SetupStore(store.root);
    await reopened.initialize(logger);
    expect(reopened.configuration.companionAudio).toMatchObject(preferences);
    expect(reopened.workerPolicyPending).toBe(true);
    expect(await readFile(workerFile, "utf8")).toBe(before);
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", workerFile);
    const recovered = new SetupStore(store.root);
    await recovered.initialize(logger);
    expect(recovered.workerPolicyPending).toBe(false);
    const published = await readFile(workerFile, "utf8");
    expect(JSON.parse(published)).toMatchObject({
      preparation: { track: preferences.preparationTrack, minimumConfidence: preferences.minimumConfidence },
      arrIntegration: { enabled: false, automaticRepair: false },
    });
    await recovered.reconcileWorkerPolicy();
    expect(await readFile(workerFile, "utf8")).toBe(published);
    expect(recovered.configuration.generation).toBe(store.configuration.generation);
  } finally {
    await app.close();
  }
});
