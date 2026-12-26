import { accountFixture, grant, ownerPassword, listenerPassword } from "./account-routes-test-support.js";
import { describe, expect, it, vi } from "vitest";
import { sessionAllowedFor } from "../emby.js";
import { currentStatus } from "../status.js";
import { config } from "../config.js";
import { embyConnection } from "../emby-connection.js";
import { hashSecret } from "./password-test-support.js";

describe("account access", () => {
  const fixture = accountFixture();

  it("saves companion preferences per account, preserves them on partial writes, and clears them explicitly", async () => {
    const url = "/api/preferences/playback";
    const get = async (cookie: string) => (await fixture.app.inject({ url, headers: { cookie } })).json();
    const save = (cookie: string, payload: object) =>
      fixture.app.inject({ method: "POST", url, headers: { cookie }, payload });
    const first = await save(fixture.owner, {
      primaryLanguage: "es",
      companionLanguage: "en",
      companionTrackType: "description",
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      primaryLanguage: "es",
      companionLanguage: "en",
      companionTrackType: "description",
    });
    expect(await get(fixture.listenerCookie)).not.toHaveProperty("companionLanguage");
    expect(
      (await save(fixture.listenerCookie, { companionLanguage: "pt-br", companionTrackType: "standard" })).statusCode,
    ).toBe(200);
    expect((await save(fixture.owner, { nextEpisodeBehavior: "ask" })).statusCode).toBe(200);
    expect(await get(fixture.owner)).toMatchObject({
      companionLanguage: "en",
      companionTrackType: "description",
      nextEpisodeBehavior: "ask",
    });
    expect((await save(fixture.owner, { companionTrackType: "unknown" })).statusCode).toBe(400);
    expect((await save(fixture.owner, { companionLanguage: "English description" })).statusCode).toBe(400);
    expect(await get(fixture.owner)).toMatchObject({ companionLanguage: "en", companionTrackType: "description" });
    expect((await save(fixture.owner, { companionLanguage: "", companionTrackType: "any" })).statusCode).toBe(200);
    expect(await get(fixture.owner)).toEqual({ primaryLanguage: "es", nextEpisodeBehavior: "ask" });
    expect(await get(fixture.listenerCookie)).toMatchObject({
      companionLanguage: "pt-br",
      companionTrackType: "standard",
    });
  });

  it("scopes titles, filters, counts and artwork without retaining old grants", async () => {
    let visible = [{ Id: "allowed" }];
    let embyStatus = 200;
    let disabled = false;
    const fetcher = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      if (url.pathname === "/emby/System/Info") return Response.json({ Id: "test-server" });
      if (url.pathname === "/emby/Users/emby-one")
        return Response.json({ Id: "emby-one", Policy: { IsDisabled: disabled } }, { status: embyStatus });
      if (url.pathname === "/emby/Users/emby-one/Items")
        return Response.json({ Items: visible, TotalRecordCount: visible.length });
      if (url.pathname === "/emby/Items/allowed/Images/Primary")
        return new Response(new Uint8Array([1]), { headers: { "Content-Type": "image/png" } });
      throw new Error("Unexpected Emby endpoint.");
    });
    vi.stubGlobal("fetch", fetcher);
    fixture.db.savePreferences(fixture.listener.id, { primaryLanguage: "eng", nextEpisodeBehavior: "stop" });
    const browse = (url: string, token = fixture.listenerCookie) =>
      fixture.app.inject({ url, headers: { cookie: token } });
    const admin = (await browse("/api/library?primaryLanguage=en", fixture.owner)).json();
    expect(admin.total).toBe(2);
    const response = await browse("/api/library?trackType=description&accountId=owner&userId=library-owner");
    expect(response.statusCode, response.body).toBe(200);
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.json()).toMatchObject({
      total: 1,
      mediaTypeCounts: { movies: 1, episodes: 0 },
      items: [{ id: "emby:allowed" }],
      primaryLanguages: [{ value: "en" }],
      companionLanguages: [{ value: "es" }],
      contentTypes: [{ value: "movie" }],
    });
    expect((await browse("/api/library?search=restricted")).json().total).toBe(0);
    expect((await browse("/api/library?primaryLanguage=ja")).json().total).toBe(0);
    expect((await browse("/api/library?primaryLanguage=*")).json()).toMatchObject({
      total: 1,
      items: [{ id: "emby:allowed" }],
      companionLanguages: [{ value: "es" }],
    });
    expect((await browse("/api/library?primaryLanguage=*&search=restricted")).json().total).toBe(0);
    expect((await browse("/api/library?companion=ja")).json().total).toBe(0);
    expect((await browse("/api/library/artwork/emby%3Aallowed")).statusCode).toBe(200);
    expect((await browse("/api/library/artwork/emby%3Arestricted")).statusCode).toBe(404);
    expect(fetcher.mock.calls.some(([url]) => String(url).includes("/Items/restricted/Images"))).toBe(false);

    visible = [];
    const revoked = (await browse("/api/library")).json();
    expect(revoked).toMatchObject({
      total: 0,
      items: [],
      primaryLanguages: [],
      companionLanguages: [],
      contentTypes: [],
    });
    expect(revoked.scopeRevision).not.toBe(response.json().scopeRevision);
    expect((await browse("/api/library/artwork/emby%3Aallowed")).statusCode).toBe(404);
    disabled = true;
    const denied = await browse("/api/library");
    expect(denied.statusCode).toBe(403);
    expect(denied.json().error).toMatch(/Emby profile is disabled.*administrator/);
    expect((await browse("/api/library/artwork/emby%3Aallowed")).statusCode).toBe(404);
    disabled = false;
    embyStatus = 503;
    expect((await browse("/api/library")).statusCode).toBe(503);
  });

  it("does not grant catalog or artwork access to a device-only listener", async () => {
    fixture.db.create(
      "Device Listener",
      "listener",
      { embyUserId: null, embyDeviceId: "shared" },
      hashSecret(listenerPassword),
    );
    const token = fixture.cookie(await fixture.login("Device Listener", listenerPassword));
    const headers = { cookie: token };
    expect((await fixture.app.inject({ url: "/api/setup/status", headers })).json().account.canBrowse).toBe(false);
    for (const url of ["/api/library", "/api/library?primaryLanguage=*", "/api/library/artwork/emby%3Aallowed"]) {
      expect((await fixture.app.inject({ url, headers })).statusCode).toBe(403);
    }
  });

  it("does not carry an Emby grant across providers and relinks without losing preferences", async () => {
    fixture.db.savePreferences(fixture.listener.id, { primaryLanguage: "spa", nextEpisodeBehavior: "ask" });
    vi.spyOn(config, "mediaProvider", "get").mockReturnValue("jellyfin");
    const headers = { cookie: fixture.listenerCookie };
    expect((await fixture.app.inject({ url: "/api/setup/status", headers })).json().account.canBrowse).toBe(false);
    expect((await fixture.app.inject({ url: "/api/library", headers })).statusCode).toBe(403);
    const url = `/api/admin/accounts/${fixture.listener.id}/grant`;
    expect(
      (await fixture.app.inject({ method: "PUT", url, headers, payload: { embyUserId: "emby-one" } })).statusCode,
    ).toBe(403);
    const relink = await fixture.app.inject({
      method: "PUT",
      url,
      headers: { cookie: fixture.owner },
      payload: { embyUserId: "emby-one" },
    });
    expect(relink.json()).toMatchObject({ id: fixture.listener.id, needsRelink: false });
    expect(relink.json()).not.toHaveProperty("grantSource");
    expect((await fixture.app.inject({ url: "/api/account/history", headers })).statusCode).toBe(401);
    const newCookie = fixture.cookie(await fixture.login(fixture.listener.username, listenerPassword));
    expect(
      (await fixture.app.inject({ url: "/api/setup/status", headers: { cookie: newCookie } })).json(),
    ).toMatchObject({
      account: { canBrowse: true },
      draft: { playback: { primaryLanguage: "spa", nextEpisodeBehavior: "ask" } },
    });
  });

  it("denies unbound grants even on the original provider", async () => {
    fixture.db.create("Legacy Listener", "listener", grant, hashSecret(listenerPassword));
    const headers = { cookie: fixture.cookie(await fixture.login("Legacy Listener", listenerPassword)) };
    expect((await fixture.app.inject({ url: "/api/setup/status", headers })).json().account.canBrowse).toBe(false);
    expect((await fixture.app.inject({ url: "/api/library", headers })).statusCode).toBe(403);
    expect(
      sessionAllowedFor(
        fixture.db.list().find(row => row.username === "Legacy Listener")!,
        { Id: "session", UserId: "emby-one" },
      ),
    ).toBe(false);
  });

  it("rejects a stable but blocked device in both grant paths without changing the original grant", async () => {
    vi.spyOn(config, "allowedPlaybackDevices", "get").mockReturnValue(new Set(["another"]));
    const headers = { cookie: fixture.owner };
    const options = (await fixture.app.inject({ url: "/api/setup/media-server/options", headers })).json();
    expect(options.devices).toMatchObject([
      { id: "shared", shareable: true, listenerEligible: false },
      { id: "unstable", listenerEligible: false },
    ]);
    const grantUrl = "/api/admin/accounts/" + fixture.listener.id + "/grant";
    expect(
      (await fixture.app.inject({ method: "PUT", url: grantUrl, headers, payload: { embyDeviceId: "shared" } }))
        .statusCode,
    ).toBe(400);
    expect(
      (
        await fixture.app.inject({
          method: "POST",
          url: "/api/admin/accounts",
          headers,
          payload: {
            username: "Blocked",
            password: ownerPassword,
            role: "listener",
            embyDeviceId: "shared",
          },
        })
      ).statusCode,
    ).toBe(400);
    expect(fixture.db.forMediaServer(fixture.listener, embyConnection().grantSource).embyUserId).toBe("emby-one");
    expect(fixture.db.credentials("Blocked")).toBeNull();
  });

  it("does not record an item if playback permissions changed while resolving the same server", async () => {
    const revision = vi.spyOn(config, "runtimeRevision", "get").mockReturnValue(1);
    vi.mocked(currentStatus).mockImplementationOnce(async () => {
      revision.mockReturnValue(2);
      return {
        status: {
          sessionId: "same",
          nowPlaying: { id: "same", title: "Old item" },
          companionAudio: { available: true },
        },
      } as never;
    });
    const response = await fixture.app.inject({
      method: "POST",
      url: "/api/account/history",
      headers: { cookie: fixture.listenerCookie },
      payload: { sessionId: "same", itemId: "same" },
    });
    expect(response.statusCode).toBe(409);
    expect(fixture.db.history.list(fixture.listener.id)).toEqual([]);
  });

  it("uses account-scoped playback when validating history writes", async () => {
    vi.mocked(currentStatus).mockResolvedValueOnce({ status: { sessionId: null } } as never);
    const response = await fixture.app.inject({
      method: "POST",
      url: "/api/account/history",
      headers: { cookie: fixture.listenerCookie },
      payload: { sessionId: "other-session", itemId: "other-item", title: "fabricated" },
    });
    expect(response.statusCode).toBe(409);
    expect(currentStatus).toHaveBeenCalledWith(
      "other-session",
      expect.objectContaining({ id: fixture.listener.id, embyUserId: "emby-one" }),
    );
    expect(fixture.db.history.list(fixture.listener.id)).toEqual([]);
    expect(sessionAllowedFor(fixture.listener, { Id: "other", UserId: "emby-two", DeviceId: "shared" })).toBe(false);
    expect(sessionAllowedFor(fixture.listener, { Id: "mine", UserId: "emby-one", DeviceId: "another-tv" })).toBe(true);
    expect(
      sessionAllowedFor(
        { ...fixture.listener, embyUserId: null, embyDeviceId: "shared" },
        { Id: "other", UserId: "emby-two", DeviceId: "shared" },
      ),
    ).toBe(true);
  });
});
