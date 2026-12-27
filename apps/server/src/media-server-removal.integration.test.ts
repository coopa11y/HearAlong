import { readdir, readFile, readlink } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { embyConnection } from "./emby-connection.js";
import { readSetupPair } from "./setup/store.js";
import { openPrivateDatabase } from "./private-database.js";
import {
  serverFixture,
  providerFixture,
  emby,
  jellyfin,
  primaryKey,
  secondaryKey,
} from "./media-server-test-support.js";

describe("media server removal.integration", () => {
  const fixture = serverFixture();

  it.each(["default", "additional"])(
    "preserves %s key rotations but never revives grants after a replacement",
    async kind => {
      const second = await fixture.addSecond();
      const additional = kind === "additional";
      const suffix = additional ? second : "";
      const url = additional ? jellyfin : emby;
      const provider = additional ? "jellyfin" : "emby";
      const key = additional ? secondaryKey : primaryKey;
      const id = additional ? fixture.store.configuration.mediaServers![0]!.id : "default";
      const policy = path.join(fixture.root, "worker-policy.json");
      vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", policy);
      const listener = fixture.accounts.list()[0]!;
      const primary = embyConnection().grantSource;
      const other = embyConnection("jellyfin", jellyfin, "", "Jellyfin-identity").grantSource;
      const [removed, retained] = additional ? ([other, primary] as const) : ([primary, other] as const);
      fixture.accounts.linkListener(listener.id, {
        grantSource: other,
        embyUserId: "same-profile",
        embyDeviceId: null,
      });
      await fixture.store.update(({ configuration, secrets }) => {
        const server = additional ? configuration.mediaServers![0]! : configuration;
        server.access.userId = "same-profile";
        server.mediaPaths = [{ embyPath: "/fixture", containerPath: fixture.root, readable: true }];
        if (additional) secrets.mediaServerKeys![id] = "retired-key";
        else secrets.embyApiKey = "retired-key";
      });
      fixture.store.applyRuntime();
      await fixture.store.reconcileWorkerPolicy();
      const save = (apiKey: string, replacementConfirmation?: string) =>
        fixture.app.inject({
          method: "POST",
          url: "/api/setup/media-server" + suffix,
          headers: { cookie: fixture.owner },
          payload: { url, provider, apiKey, replacementConfirmation },
        });
      expect((await save(key)).json().status.draft).toMatchObject({
        access: { userId: "same-profile" },
        mediaPaths: [{ embyPath: "/fixture" }],
      });
      expect((await save(key, "obsolete")).statusCode).toBe(400);
      expect(fixture.accounts.forMediaServer(listener, removed).grantSource).toBe(removed);

      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
        String(input).endsWith("/System/Info")
          ? Response.json({ ProductName: "Jellyfin", Id: "replacement" })
          : providerFixture(input, init),
      );
      expect((await save("")).statusCode).toBe(400);
      const challenge = await save(key);
      expect(challenge.statusCode).toBe(409);
      expect(challenge.json().error).toContain("removes listener access");
      const confirmation = challenge.json().replacementConfirmation;
      expect(confirmation).toMatch(/^[a-f0-9]{64}$/);
      expect((await save(key, "stale")).statusCode).toBe(409);
      expect(fixture.store.configuration.pendingMediaServerRemovals).toBeUndefined();
      expect(
        (additional ? fixture.store.configuration.mediaServers![0]! : fixture.store.configuration).access.userId,
      ).toBe("same-profile");
      expect(fixture.accounts.forMediaServer(listener, removed).grantSource).toBe(removed);
      vi.spyOn(fixture.accounts, "revokeMediaServerGrants").mockImplementation(() => {
        throw new Error("Interrupted");
      });
      expect((await save(key, confirmation)).statusCode).toBe(503);
      const disk = (await readSetupPair(fixture.root)).configuration;
      expect(disk.pendingMediaServerRemovals).toEqual([{ id, grantSource: removed, replacement: true }]);
      expect(additional ? disk.mediaServers![0]! : disk).toMatchObject({ access: { userId: "" }, mediaPaths: [] });
      if (!additional) expect(JSON.parse(await readFile(policy, "utf8")).arrIntegration.receiptMappings).toEqual([]);
      vi.stubGlobal("fetch", providerFixture);
      expect((await save(key)).statusCode).toBe(503);
      await fixture.restart();
      expect(fixture.store.configuration.pendingMediaServerRemovals).toBeUndefined();
      const restore = await save(key, confirmation);
      expect(restore.statusCode).toBe(409);
      expect(restore.json().replacementConfirmation).not.toBe(confirmation);
      expect((await save(key, restore.json().replacementConfirmation)).statusCode).toBe(200);
      expect(fixture.accounts.forMediaServer(listener, removed).grantSource).toBeNull();
      expect(fixture.accounts.forMediaServer(listener, retained).grantSource).toBe(retained);
    },
  );

  it("removes only the confirmed media connection, keys and grants without deleting accounts", async () => {
    const headers = { cookie: fixture.owner };
    const query = await fixture.addSecond();
    const target = fixture.store.configuration.mediaServers![0]!;
    const listener = fixture.accounts.list()[0]!;
    const primarySource = embyConnection().grantSource;
    const secondarySource = embyConnection(target.provider, target.url, "", target.serverId).grantSource;
    fixture.accounts.linkListener(listener.id, {
      grantSource: secondarySource,
      embyUserId: "same-profile",
      embyDeviceId: null,
    });
    const path = "/api/setup/media-server";
    const remove = (params: string, url: string, cookie = fixture.owner) =>
      fixture.app.inject({
        method: "DELETE",
        url: path + params,
        headers: { cookie },
        payload: { url },
      });
    expect((await remove(query, jellyfin, await fixture.signIn("Listener"))).statusCode).toBe(403);
    expect((await remove(query, emby)).statusCode).toBe(400);
    expect((await remove("", emby)).statusCode).toBe(400);

    const response = await remove(query, jellyfin);
    expect(response.statusCode).toBe(200);
    expect(response.json().mediaServers.map((row: { id: string }) => row.id)).toEqual(["default"]);
    expect((await fixture.app.inject({ url: "/api/setup/status" + query, headers })).statusCode).toBe(404);
    expect((await readSetupPair(fixture.root)).secrets.mediaServerKeys?.[target.id]).toBeUndefined();
    expect(fixture.accounts.forMediaServer(listener, secondarySource).grantSource).toBeNull();
    expect(fixture.accounts.forMediaServer(listener, primarySource).grantSource).toBe(primarySource);

    const last = await remove("", emby);
    expect(last.statusCode).toBe(200);
    expect(last.json()).toMatchObject({ mode: "setup", ownerPasswordConfigured: true, mediaServers: [] });
    const saved = await readSetupPair(fixture.root);
    expect(saved.secrets.embyApiKey).toBe("");
    expect(saved.configuration.mediaPaths).toEqual([]);
    expect(fixture.accounts.forMediaServer(listener, primarySource).grantSource).toBeNull();
    expect(fixture.accounts.account(listener.id)?.enabled).toBe(true);
  });

  it.each(["default", "additional"] as const)(
    "recovers a %s disconnect after a failed grant write and restart",
    async kind => {
      const additional = kind === "additional";
      const query = additional ? await fixture.addSecond() : "";
      if (additional) await fixture.configureServer(query);
      const url = additional ? jellyfin : emby;
      const row = additional
        ? fixture.store.configuration.mediaServers![0]!
        : { id: "default", provider: "emby" as const, serverId: "Emby-identity" };
      const removedSource = embyConnection(row.provider, url, "", row.serverId).grantSource;
      const retainedSource = additional
        ? embyConnection().grantSource
        : embyConnection("jellyfin", jellyfin, "", "Jellyfin-identity").grantSource;
      const listener = fixture.accounts.list()[0]!;
      const profileGrant = (grantSource: string) => ({ embyUserId: "same-profile", embyDeviceId: null, grantSource });
      fixture.accounts.linkListener(listener.id, profileGrant(removedSource));
      fixture.accounts.linkListener(listener.id, profileGrant(retainedSource));
      const withDatabase = (sql: string) => {
        const db = openPrivateDatabase(fixture.database());
        try {
          db.exec(sql);
        } finally {
          db.close();
        }
      };
      withDatabase(
        "CREATE TRIGGER fixture_failed_grant_write BEFORE DELETE ON account_media_grants BEGIN SELECT RAISE(ABORT, 'Fixture write failure'); END",
      );
      const endpoint = "/api/setup/media-server";
      const removed = await fixture.app.inject({
        method: "DELETE",
        url: endpoint + query,
        headers: { cookie: fixture.owner },
        payload: { url },
      });
      expect(removed.statusCode, removed.body).toBe(503);
      expect(removed.body).not.toContain("Fixture write failure");
      expect((await readSetupPair(fixture.root)).configuration.pendingMediaServerRemovals).toEqual([
        { id: row.id, grantSource: removedSource },
      ]);
      expect(fixture.accounts.forMediaServer(listener, removedSource).grantSource).toBe(removedSource);

      // Reopen both on-disk stores before allowing the interrupted grant write to succeed.
      await fixture.restart();
      const reconnect = () =>
        fixture.app.inject({
          method: "POST",
          url: endpoint,
          headers: { cookie: fixture.owner },
          payload: {
            url,
            provider: row.provider,
            apiKey: additional ? secondaryKey : primaryKey,
            add: additional,
          },
        });
      expect((await reconnect()).statusCode).toBe(503);
      const prior = { cookie: await fixture.signIn("Listener") };
      if (additional) {
        expect((await fixture.app.inject({ url: "/api/session" + query, headers: prior })).statusCode).toBe(404);
        expect((await fixture.app.inject({ url: "/api/session", headers: prior })).json().nowPlaying?.title).toBe(
          "Emby fixture movie",
        );
      }

      withDatabase("DROP TRIGGER fixture_failed_grant_write");
      await fixture.restart();
      expect((await readSetupPair(fixture.root)).configuration.pendingMediaServerRemovals).toBeUndefined();
      const added = await reconnect();
      expect(added.statusCode, added.body).toBe(200);
      const rebound = additional
        ? `?server=${added.json().status.mediaServers.find((server: { provider: string }) => server.provider === "jellyfin").id}`
        : "";
      expect(fixture.accounts.forMediaServer(listener, removedSource).grantSource).toBeNull();
      expect(fixture.accounts.forMediaServer(listener, retainedSource).grantSource).toBe(retainedSource);
      await fixture.configureServer(rebound);
      const credentials = { cookie: fixture.owner };
      if (!additional)
        expect(
          (await fixture.app.inject({ method: "POST", url: "/api/setup/finish", headers: credentials })).statusCode,
        ).toBe(200);
      const listenerHeaders = { cookie: await fixture.signIn("Listener") };
      expect(
        (await fixture.app.inject({ url: "/api/session" + rebound, headers: listenerHeaders })).json().nowPlaying,
      ).toBeNull();
      const grant = `/api/admin/accounts/${listener.id}/grant${rebound}`;
      const list = await fixture.app.inject({ url: "/api/admin/accounts" + rebound, headers: credentials });
      expect(list.statusCode, list.body).toBe(200);
      expect(list.json()).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: listener.id, needsRelink: true })]),
      );
      expect(
        (
          await fixture.app.inject({
            method: "PUT",
            url: grant,
            headers: credentials,
            payload: { embyUserId: "same-profile" },
          })
        ).statusCode,
      ).toBe(200);
      expect(fixture.accounts.forMediaServer(listener, removedSource).grantSource).toBe(removedSource);
      const freshHeaders = { cookie: await fixture.signIn("Listener") }; // Grant changes revoke existing sessions.
      expect(
        (await fixture.app.inject({ url: "/api/session" + rebound, headers: freshHeaders })).json().nowPlaying?.title,
      ).toBe(additional ? "Jellyfin fixture movie" : "Emby fixture movie");
    },
  );

  it("retires removed catalogs after in-flight work and preserves them when the disconnect write fails", async () => {
    const headers = { cookie: fixture.owner };
    await fixture.app.inject({ url: "/api/library/scan-status", headers });
    for (let cycle = 0; cycle < 3; cycle++) {
      const query = await fixture.addSecond();
      await fixture.configureServer(query);
      const id = new URLSearchParams(query.slice(1)).get("server");
      const filename = `library-${id}.sqlite`;
      await vi.waitFor(async () =>
        expect((await fixture.app.inject({ url: "/api/library/scan-status" + query, headers })).json().scanning).toBe(
          false,
        ),
      );
      const disconnect = () =>
        fixture.app.inject({
          method: "DELETE",
          url: "/api/setup/media-server" + query,
          headers,
          payload: { url: jellyfin },
        });
      vi.spyOn(fixture.store, "update").mockRejectedValueOnce(new Error("Fixture configuration write failure."));
      expect((await disconnect()).statusCode).toBe(400);
      expect(await readdir(fixture.root)).toContain(filename);
      expect((await fixture.app.inject({ url: "/api/library/scan-status" + query, headers })).statusCode).toBe(200);
      vi.restoreAllMocks();

      let release!: () => void;
      const wait = new Promise<void>(resolve => {
        release = resolve;
      });
      let fetching = false;
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = new URL(String(input));
        if (url.origin === jellyfin && url.pathname.endsWith("/Items")) {
          fetching = true;
          await wait;
        }
        return providerFixture(input, init);
      });
      expect(
        (await fixture.app.inject({ method: "POST", url: "/api/library/refresh" + query, headers })).statusCode,
      ).toBe(202);
      let deletion: ReturnType<typeof disconnect> | undefined;
      try {
        await vi.waitFor(() => expect(fetching).toBe(true));
        deletion = disconnect();
        await vi.waitFor(() =>
          expect(fixture.store.configuration.mediaServers?.some(server => server.id === id)).toBe(false),
        );
        expect(await readdir(fixture.root)).toContain(filename);
        expect((await fixture.app.inject({ url: "/api/library/scan-status" + query, headers })).statusCode).toBe(404);
      } finally {
        release();
      }
      expect((await deletion)!.statusCode).toBe(200);
      const files = await readdir(fixture.root);
      expect(files.filter(file => file.startsWith(filename))).toEqual([]);
      expect(files).toContain("library.sqlite");
      if (process.platform === "linux") {
        const fds = await readdir("/proc/self/fd");
        const targets = await Promise.all(fds.map(fd => readlink(`/proc/self/fd/${fd}`).catch(() => "")));
        expect(targets.filter(target => target.includes(filename))).toEqual([]);
      }
    }
  });
});
