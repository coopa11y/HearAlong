import { describe, expect, it, vi } from "vitest";
import { readSetupPair } from "./setup/store.js";
import {
  serverFixture,
  plexFixture,
  providerFixture,
  emby,
  jellyfin,
  plex,
  primaryKey,
  secondaryKey,
  plexKey,
} from "./media-server-test-support.js";

describe("concurrent media servers", () => {
  const fixture = serverFixture();

  it("persists both servers, keeps their playback and catalogs separate, and requires an independent grant", async () => {
    const headers = { cookie: fixture.owner };
    const server = await fixture.addSecond();
    expect((await fixture.app.inject({ url: "/api/session" + server, headers })).statusCode).toBe(503);
    await fixture.configureServer(server);
    const saved = await readSetupPair(fixture.root);
    expect(saved.secrets.embyApiKey).toBe(primaryKey);
    expect(Object.values(saved.secrets.mediaServerKeys ?? {})).toEqual([secondaryKey]);
    expect(saved.configuration.emby.url).toBe(emby);
    expect(saved.configuration.mediaServers?.[0]?.mediaPaths[0]?.containerPath).toBe(fixture.root);
    const playing = await Promise.all(
      ["", server].map(query => fixture.app.inject({ url: "/api/session" + query, headers })),
    );
    expect(playing.map(response => response.json().nowPlaying?.title)).toEqual([
      "Emby fixture movie",
      "Jellyfin fixture movie",
    ]);
    expect(playing.map(response => response.json().sessionId)).toEqual(["same-session", "same-session"]);
    const controls = await Promise.all(
      ["", server].map((query, index) =>
        fixture.app.inject({
          method: "POST",
          url: "/api/session/same-session/control" + query,
          headers,
          payload: { command: "pause", playbackTarget: playing[index]!.json().playbackTarget },
        }),
      ),
    );
    expect(controls.map(response => response.statusCode)).toEqual([204, 204]);
    await Promise.all(
      ["", server].map(query => fixture.app.inject({ method: "POST", url: "/api/library/refresh" + query, headers })),
    );
    await vi.waitFor(async () => {
      const pages = await Promise.all(
        ["", server].map(query => fixture.app.inject({ url: "/api/library" + query, headers })),
      );
      expect(pages.map(response => response.json().items?.[0]?.title)).toEqual([
        "Emby fixture movie",
        "Jellyfin fixture movie",
      ]);
    });
    const listenerHeaders = { cookie: await fixture.signIn("Listener") };
    const denied = await fixture.app.inject({ url: "/api/session" + server, headers: listenerHeaders });
    expect(denied.json().nowPlaying).toBeNull();
    expect((await fixture.app.inject({ url: "/api/library" + server, headers: listenerHeaders })).statusCode).toBe(403);
    const listener = fixture.accounts.list()[0]!;
    const granted = await fixture.app.inject({
      method: "PUT",
      url: `/api/admin/accounts/${listener.id}/grant${server}`,
      headers,
      payload: { embyUserId: "same-profile" },
    });
    expect(granted.statusCode, granted.body).toBe(200);
    listenerHeaders.cookie = await fixture.signIn("Listener");
    const authorized = await Promise.all(
      ["", server].map(query => fixture.app.inject({ url: "/api/session" + query, headers: listenerHeaders })),
    );
    expect(authorized.map(response => response.json().nowPlaying?.title)).toEqual([
      "Emby fixture movie",
      "Jellyfin fixture movie",
    ]);
    const libraries = await Promise.all(
      ["", server].map(query => fixture.app.inject({ url: "/api/library" + query, headers: listenerHeaders })),
    );
    expect(libraries.map(response => response.json().items?.[0]?.title)).toEqual([
      "Emby fixture movie",
      "Jellyfin fixture movie",
    ]);
    const status = (await fixture.app.inject({ url: "/api/setup/status" + server, headers: listenerHeaders })).json();
    expect(status.mediaServers).toHaveLength(2);
    expect(status.mediaServers.every((row: { url?: string }) => !row.url)).toBe(true);
    const grantUrl = `/api/admin/accounts/${listener.id}/grant${server}`;
    expect((await fixture.app.inject({ method: "DELETE", url: grantUrl, headers: listenerHeaders })).statusCode).toBe(
      403,
    );
    expect((await fixture.app.inject({ method: "DELETE", url: grantUrl, headers })).json().needsRelink).toBe(true);
    expect(
      (
        await fixture.app.inject({
          method: "PUT",
          url: `/api/admin/accounts/${listener.id}/grant`,
          headers,
          payload: { embyUserId: "same-profile" },
        })
      ).statusCode,
    ).toBe(200);
    const audit = fixture.accounts.recentSecurityEvents();
    const alternateId = new URLSearchParams(server.slice(1)).get("server");
    expect(audit).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: "change-grant", target: listener.id, serverId: "default", status: 200 }),
        expect.objectContaining({ action: "change-grant", target: listener.id, serverId: alternateId, status: 200 }),
        expect.objectContaining({ action: "revoke-grant", target: listener.id, serverId: alternateId, status: 403 }),
        expect.objectContaining({ action: "change-media-paths", serverId: alternateId, status: 200 }),
      ]),
    );
    expect(JSON.stringify(audit)).not.toMatch(/fixture-jellyfin-only|https:\/\/jellyfin|same-profile/);
    listenerHeaders.cookie = await fixture.signIn("Listener");
    expect(
      (await fixture.app.inject({ url: "/api/session" + server, headers: listenerHeaders })).json().nowPlaying,
    ).toBeNull();
    expect((await fixture.app.inject({ url: "/api/session", headers: listenerHeaders })).json().nowPlaying?.title).toBe(
      "Emby fixture movie",
    );
    expect((await fixture.app.inject({ url: "/api/session?server=invalid", headers })).statusCode).toBe(404);
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).startsWith(jellyfin)) throw new Error("Jellyfin fixture offline");
      return providerFixture(input, init);
    });
    const [stillPlaying, offline] = await Promise.all(
      ["", server].map(query => fixture.app.inject({ url: "/api/session" + query, headers })),
    );
    expect(stillPlaying?.json().nowPlaying?.title).toBe("Emby fixture movie");
    expect(offline?.statusCode).toBe(502);
    expect((await fixture.app.inject({ url: "/api/media-server/health" + server, headers })).statusCode).toBe(503);
    expect((await fixture.app.inject({ url: "/api/media-server/health", headers })).statusCode).toBe(200);
  });

  it("uses the existing settings, catalog, and authorization boundaries for all three providers", async () => {
    const headers = { cookie: fixture.owner };
    const second = await fixture.addSecond();
    await fixture.configureServer(second);
    const added = await fixture.app.inject({
      method: "POST",
      url: "/api/setup/media-server",
      headers,
      payload: { url: plex, provider: "plex", apiKey: plexKey, add: true },
    });
    expect(added.statusCode, added.body).toBe(200);
    expect(added.body).not.toContain(plexKey);
    const plexRow = added.json().status.mediaServers.find((row: { provider: string }) => row.provider === "plex");
    const third = "?server=" + plexRow.id;
    expect(
      (
        await fixture.app.inject({
          method: "POST",
          url: "/api/setup/access" + third,
          headers,
          payload: { userId: "plex-token-library", allowAllDevices: true },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await fixture.app.inject({
          method: "POST",
          url: "/api/setup/media" + third,
          headers,
          payload: { mappings: [{ embyPath: "/fixture", containerPath: fixture.root }] },
        })
      ).statusCode,
    ).toBe(200);
    const saved = await readSetupPair(fixture.root);
    expect(saved.configuration.mediaServers?.map(row => row.provider)).toEqual(["jellyfin", "plex"]);
    expect(saved.secrets.mediaServerKeys?.[plexRow.id]).toBe(plexKey);
    const scopes = ["", second, third];
    const session = await Promise.all(
      scopes.map(query => fixture.app.inject({ url: "/api/session" + query, headers })),
    );
    expect(session.map(result => result.json().nowPlaying?.title)).toEqual([
      "Emby fixture movie",
      "Jellyfin fixture movie",
      "Plex fixture movie",
    ]);
    for (const scope of scopes) {
      const options = (await fixture.app.inject({ url: "/api/setup/media-server/options" + scope, headers })).json();
      expect(options.devices).toMatchObject([{ id: "same-device", listenerEligible: true }]);
      const submit = (url: string, payload: object) =>
        fixture.app.inject({ method: "POST", url: url + scope, headers, payload });
      const invalidMapping = await submit("/api/setup/media", { mappings: [{ containerPath: fixture.root }] });
      expect(invalidMapping.statusCode).toBe(400);
      expect(invalidMapping.json().error).toBe("Media server path is required.");
      expect((await submit("/api/setup/access", { userId: "missing", allowAllDevices: true })).statusCode).toBe(400);
      expect((await submit("/api/setup/access", { userId: options.users[0].id })).statusCode).toBe(400);
      expect(
        (
          await submit("/api/setup/access", {
            userId: options.users[0].id,
            allowAllDevices: false,
            allowedDevices: ["removed"],
          })
        ).statusCode,
      ).toBe(400);
      const unsupported = await submit("/api/session/same-session/prepare", {
        streamIndex: 0,
        playbackTarget: session[scopes.indexOf(scope)]!.json().playbackTarget,
      });
      expect(unsupported.statusCode).toBe(409);
      expect(unsupported.json().error).toMatch(/cannot switch audio tracks remotely/);
    }
    expect(await readSetupPair(fixture.root)).toEqual(saved);
    await Promise.all(
      scopes.map(query => fixture.app.inject({ method: "POST", url: "/api/library/refresh" + query, headers })),
    );
    await vi.waitFor(async () => {
      const pages = await Promise.all(
        scopes.map(query => fixture.app.inject({ url: "/api/library" + query, headers })),
      );
      expect(pages.map(result => result.json().items?.[0]?.title)).toEqual([
        "Emby fixture movie",
        "Jellyfin fixture movie",
        "Plex fixture movie",
      ]);
    });
    const target = fixture.accounts.list()[0]!;
    const grantRoute = `/api/admin/accounts/${target.id}/grant${third}`;
    expect(
      (
        await fixture.app.inject({
          method: "PUT",
          url: grantRoute,
          headers,
          payload: { embyUserId: "plex-token-library" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await fixture.app.inject({ method: "PUT", url: grantRoute, headers, payload: { embyDeviceId: "same-device" } }))
        .statusCode,
    ).toBe(200);
    const listener = { cookie: await fixture.signIn("Listener") };
    expect(
      (await fixture.app.inject({ url: "/api/session" + third, headers: listener })).json().nowPlaying?.title,
    ).toBe("Plex fixture movie");
    expect((await fixture.app.inject({ url: "/api/library" + third, headers: listener })).statusCode).toBe(403);
  });

  it("links a Plex account, restricts its Browse, artwork and playback, and fails closed on revocation", async () => {
    const personal = "fixture-listener-only",
      cloud = "fixture-cloud-only";
    let denied = false,
      bypass = false,
      switchedUser = false;
    const movie = (id: string, title: string) => ({
      ratingKey: id,
      type: "movie",
      title,
      duration: 60000,
      Media: [
        {
          id: 5,
          Part: [
            { id: 6, file: `/fixture/${id}.mkv`, Stream: [{ id: 7, index: 0, streamType: 2, languageCode: "eng" }] },
          ],
        },
      ],
    });
    const visible = movie("42", "Plex allowed movie"),
      hidden = movie("43", "Plex restricted movie");
    function allowedLibrary(personalAccess: boolean) {
      const Metadata = personalAccess ? [visible] : [visible, hidden];
      return { size: Metadata.length, offset: 0, totalSize: Metadata.length, Metadata };
    }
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
        return Response.json([
          {
            clientIdentifier: "Plex-identity",
            provides: "server",
            owned: false,
            accessToken: personal,
            connections: [{ uri: "http://untrusted.fixture" }],
          },
        ]);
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
        case "/library/sections/1/all":
          return reply(allowedLibrary(visibleOnly));
        case "/library/metadata/42":
          return reply({ size: 1, Metadata: [visible] });
        case "/library/metadata/42/thumb":
          return new Response("image", { headers: { "Content-Type": "image/png" } });
        case "/library/metadata/43":
          return visibleOnly ? new Response(null, { status: 404 }) : reply({ size: 1, Metadata: [hidden] });
        case "/status/sessions": {
          expect(visibleOnly).toBe(false);
          return reply({
            size: 3,
            Metadata: [
              {
                ...visible,
                viewOffset: 750,
                Session: { id: "own-session" },
                User: { id: switchedUser ? "92" : "91" },
                Player: { machineIdentifier: "own-device", state: "playing" },
              },
              {
                ...visible,
                viewOffset: 750,
                Session: { id: "other-session" },
                User: { id: 1 },
                Player: { machineIdentifier: "other-device", state: "playing" },
              },
              {
                ...hidden,
                viewOffset: 750,
                Session: { id: "hidden-session" },
                User: { id: "91" },
                Player: { machineIdentifier: "hidden-device", state: "playing" },
              },
            ],
          });
        }
        default:
          return plexFixture(url, { ...init, headers: { "X-Plex-Token": plexKey } });
      }
    });
    const headers = { cookie: fixture.owner };
    const added = await fixture.app.inject({
      method: "POST",
      url: "/api/setup/media-server",
      headers,
      payload: { url: plex, provider: "plex", apiKey: plexKey, add: true },
    });
    const query =
      "?server=" + added.json().status.mediaServers.find((row: { provider: string }) => row.provider === "plex").id;
    const call = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      pathname: string,
      payload?: object,
      cookie = fixture.owner,
      scope = query,
    ) => fixture.app.inject({ method, url: pathname + scope, headers: { cookie }, ...(payload ? { payload } : {}) });
    expect(
      (await call("POST", "/api/setup/access", { userId: "plex-token-library", allowAllDevices: true })).statusCode,
    ).toBe(200);
    expect(
      (await call("POST", "/api/setup/media", { mappings: [{ embyPath: "/fixture", containerPath: fixture.root }] }))
        .statusCode,
    ).toBe(200);
    await call("POST", "/api/library/refresh");
    await vi.waitFor(async () => expect((await call("GET", "/api/library")).json().total).toBe(2));
    const target = fixture.accounts.list()[0]!;
    const startRoute = "/api/admin/plex-profile/start",
      checkRoute = "/api/admin/plex-profile/check";
    expect(
      (await call("POST", startRoute, { listenerId: target.id }, await fixture.signIn("Listener"))).statusCode,
    ).toBe(403);
    const started = await call("POST", startRoute, { listenerId: target.id });
    expect(started.statusCode, started.body).toBe(200);
    const { challenge, url } = started.json();
    expect(url).toMatch(/^https:\/\/app.plex.tv\/auth#/);
    expect((await call("POST", checkRoute, { challenge }, fixture.owner)).statusCode).toBe(400);
    expect(
      (await call("POST", checkRoute, { listenerId: target.id, challenge }, await fixture.signIn("Owner"))).statusCode,
    ).toBe(400);
    expect((await call("POST", checkRoute, { listenerId: target.id, challenge }, fixture.owner, "")).statusCode).toBe(
      400,
    );
    const verified = await call("POST", checkRoute, { listenerId: target.id, challenge });
    expect(verified.json()).toEqual({ status: "verified", profileName: "QA Plex Listener" });
    const grant = `/api/admin/accounts/${target.id}/grant`;
    const unavailable = vi.spyOn(fixture.accounts, "linkListener").mockImplementationOnce(() => {
      throw new Error("Fixture storage temporarily unavailable.");
    });
    expect((await call("PUT", grant, { plexLinkChallenge: challenge })).statusCode).toBe(400);
    unavailable.mockRestore();
    const saved = await call("PUT", grant, { plexLinkChallenge: challenge });
    expect(saved.json()).toMatchObject({ plexProfileName: "QA Plex Listener", needsRelink: false });
    expect(saved.body).not.toContain(personal);
    expect((await call("PUT", grant, { plexLinkChallenge: challenge })).statusCode).toBe(400);
    const listener = await fixture.signIn("Listener");
    expect((await call("GET", "/api/setup/status", undefined, listener)).json().account.canBrowse).toBe(true);
    expect(
      (await call("GET", "/api/library", undefined, listener))
        .json()
        .items.map((item: { title: string }) => item.title),
    ).toEqual([visible.title]);
    expect((await call("GET", "/api/library/artwork/plex:42", undefined, listener)).statusCode).toBe(200);
    expect((await call("GET", "/api/library/artwork/plex:43", undefined, listener)).statusCode).toBe(404);
    expect(
      (await call("GET", "/api/session", undefined, listener))
        .json()
        .availableSessions.map((session: { id: string }) => session.id),
    ).toEqual(["own-session"]);
    expect((await call("POST", "/api/session/own-session/control", { command: "pause" }, listener)).statusCode).toBe(
      403,
    );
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
