import Fastify from "fastify";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { LibraryCatalogs } from "../library-catalogs.js";
import { ProviderHealth } from "../provider-health.js";
import { currentStatus } from "../status.js";
import { registerAccessPolicy, registerAccountRoutes } from "./account-routes.js";
import { AccountStore } from "./accounts.js";
import { registerActivityRoutes } from "./activity-routes.js";
import { SetupAuth } from "./auth.js";
import { MediaServerRemovals } from "./media-server-removal.js";
import { SetupStore } from "./store.js";

vi.mock("../status.js", () => ({ currentStatus: vi.fn() }));

async function open(root: string) {
  const store = new SetupStore(root);
  await store.initialize({ info() {}, warn() {} });
  const db = new AccountStore(join(root, "accounts.sqlite"));
  const auth = new SetupAuth(store, db);
  const catalogs = new LibraryCatalogs(store, () => {});
  const health = new ProviderHealth();
  const available = vi.spyOn(health, "available").mockResolvedValue(false);
  const app = Fastify();
  registerAccessPolicy(app, auth);
  registerAccountRoutes(app, store, auth);
  registerActivityRoutes(app, store, auth, catalogs, health);
  app.addHook("onClose", async () => {
    await catalogs.shutdown();
    db.close();
  });
  const notices = "/api/activity/notifications";
  const history = "/api/account/history";
  return {
    db,
    store,
    available,
    close: () => app.close(),
    disconnect: () =>
      new MediaServerRemovals(store, db, id => catalogs.retire(id)).disconnect(
        "default",
        store.configuration.emby.url,
        () => {},
      ),
    async replace(serverId: string) {
      await store.update(({ configuration, secrets }) => {
        configuration.emby = { serverId, url: "https://media.fixture", provider: "plex", serverName: serverId };
        configuration.setup.completed = true;
        secrets.embyApiKey = "fixture-key-" + serverId;
      });
      store.applyRuntime();
    },
    record(headers: { cookie: string }, title: string) {
      vi.mocked(currentStatus).mockResolvedValueOnce({
        status: {
          sessionId: "session",
          nowPlaying: { id: "plex:42", title, subtitle: null },
          companionAudio: { available: true },
        },
      } as never);
      return app.inject({
        method: "POST",
        url: history,
        headers,
        payload: { sessionId: "session", itemId: "plex:42" },
      });
    },
    notices: async (headers: { cookie: string }) => (await app.inject({ url: notices, headers })).json(),
    ack: (headers: { cookie: string }, id: string) =>
      app.inject({ method: "POST", url: notices + "/" + id + "/acknowledge", headers }),
  };
}

it("scopes same-item history and ongoing outages by provider identity across replacement, restart and removal", async () => {
  const root = await mkdtemp(join(tmpdir(), "hearalong-identity-"));
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", join(root, "unavailable.json"));
  let app = await open(root);
  try {
    const admin = (name: string) => {
      const { id } = app.db.create(
        name,
        "admin",
        { embyUserId: null, embyDeviceId: null },
        { hash: "test", salt: "test" },
      );
      return { id, headers: { cookie: "hearalong_owner=" + app.db.issueSession(id, Date.now() + 60_000) } };
    };
    const first = admin("First");
    const second = admin("Second");
    await app.replace("A");
    app.db.record(first.id, { itemId: "plex:42", title: "Unattributed legacy entry", subtitle: null });
    expect((await app.record(first.headers, "Film A")).statusCode).toBe(204);
    const [a] = await app.notices(first.headers);
    expect(a.scopeLabel).toBe("A");
    expect((await app.ack(first.headers, a.id)).statusCode).toBe(204);
    expect((await app.ack(second.headers, a.id)).statusCode).toBe(404);
    expect(await app.notices(second.headers)).toEqual([]);
    await app.close();
    app = await open(root);
    expect(await app.notices(first.headers)).toEqual([]);
    await app.replace("B");
    expect((await app.record(first.headers, "Film B")).statusCode).toBe(204);
    expect((await app.record(first.headers, "Film B")).statusCode).toBe(204);
    expect(
      app.db
        .history(first.id)
        .map(item => item.title)
        .sort(),
    ).toEqual(["Film A", "Film B", "Unattributed legacy entry"]);
    expect(app.db.history(second.id)).toEqual([]);
    expect(JSON.stringify(app.db.history(first.id))).not.toMatch(/fixture-key|media\.fixture/);
    const notices = await app.notices(second.headers);
    expect(notices).toMatchObject([{ scopeLabel: "B", scope: "installation" }]);
    expect(notices[0].id).not.toBe(a.id);
    expect((await app.ack(first.headers, a.id)).statusCode).toBe(404);
    expect(await app.notices(first.headers)).toEqual(notices);
    app.available.mockResolvedValue(true);
    expect((await app.ack(first.headers, notices[0].id)).statusCode).toBe(404);
    await app.disconnect();
    await app.close();
    app = await open(root);
    expect(app.db.history(first.id)).toHaveLength(3);
    expect(app.db.history(second.id)).toEqual([]);
  } finally {
    await app.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
