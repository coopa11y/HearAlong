import { accountFixture, ownerPassword, profilePng } from "./account-routes-test-support.js";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { OWNER_ID } from "./accounts.js";

describe("HearAlong account boundaries", () => {
  const fixture = accountFixture();

  it.each([true, false])("keeps newly issued sessions at the cap (old remembered=%s)", async remembered => {
    const now = Date.now();
    const ownerSessionId = fixture.db.session(fixture.owner.split("=")[1]!)!.accountId;
    fixture.db.issueSession(ownerSessionId, now - 1);
    const previous = Array.from({ length: 20 }, () =>
      fixture.db.issueSession(ownerSessionId, now + (remembered ? 30 : 1) * 86_400_000, remembered),
    );
    const result = await fixture.app.inject({
      method: "POST",
      url: "/api/setup/login",
      payload: { username: "Test Owner", password: ownerPassword, remember: !remembered },
    });
    expect(result.statusCode).toBe(204);
    expect(
      (await fixture.app.inject({ url: "/api/preferences/playback", headers: { cookie: fixture.cookie(result) } }))
        .statusCode,
    ).toBe(200);
    expect(fixture.db.session(previous[0]!)).toBeNull();
    expect(fixture.db.session(previous[1]!)).toMatchObject({ remembered });
    expect(
      (await fixture.app.inject({ url: "/api/preferences/playback", headers: { cookie: fixture.listenerCookie } }))
        .statusCode,
    ).toBe(200);
  });

  it("registers only the current setup and preference API paths", () => {
    expect(fixture.app.hasRoute({ method: "POST", url: "/api/setup/media-server" })).toBe(true);
    expect(fixture.app.hasRoute({ method: "POST", url: "/api/setup/companion-audio" })).toBe(true);
    expect(fixture.app.hasRoute({ method: "GET", url: "/api/setup/companion-audio/status" })).toBe(true);
    expect(fixture.app.hasRoute({ method: "POST", url: "/api/preferences/playback" })).toBe(true);
    for (const url of ["/api/setup/emby", "/api/setup/audio-description", "/api/setup/playback"]) {
      expect(fixture.app.hasRoute({ method: "POST", url })).toBe(false);
    }
  });

  it("allows only the owner to view or manage plugin policy", async () => {
    expect(
      (await fixture.app.inject({ url: "/api/setup/plugins", headers: { cookie: fixture.owner } })).statusCode,
    ).toBe(200);
    expect(
      (await fixture.app.inject({ url: "/api/setup/plugins", headers: { cookie: fixture.listenerCookie } })).statusCode,
    ).toBe(403);
    expect(
      (
        await fixture.app.inject({
          method: "PUT",
          url: "/api/setup/plugins/arr",
          headers: { cookie: fixture.listenerCookie },
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await fixture.app.inject({
          method: "PUT",
          url: "/api/setup/plugins/unknown",
          headers: { cookie: fixture.owner },
          payload: { enabled: true },
        })
      ).statusCode,
    ).toBe(400);
  });

  it("protects catalog sync with authentication, same-origin checks and security events", async () => {
    const url = "/api/setup/companion-sync";
    const headers = { cookie: fixture.owner };
    const payload = { options: {}, expectedRevision: null };
    vi.stubEnv("HEARALONG_INVENTORY_POLICY_FILE", join(fixture.setupDirectory, "inventory.json"));
    vi.stubEnv("HEARALONG_INVENTORY_DB", undefined);
    try {
      expect((await fixture.app.inject(url)).statusCode).toBe(401);
      const page = await fixture.app.inject({ url, headers });
      expect(page.headers["cache-control"]).toContain("no-store");
      expect(page.json()).toMatchObject({ enabled: false, revision: null });
      expect(
        (
          await fixture.app.inject({
            method: "PUT",
            url,
            payload,
            headers: { ...headers, origin: "https://other.test" },
          })
        ).statusCode,
      ).toBe(403);
      const saved = await fixture.app.inject({ method: "PUT", url, payload, headers });
      expect(saved.statusCode).toBe(200);
      expect((await fixture.app.inject({ url, headers })).json().revision).toBe(saved.json().revision);
      expect((await fixture.app.inject({ method: "PUT", url, payload, headers })).statusCode).toBe(409);
      expect(fixture.db.recentSecurityEvents().slice(0, 3)).toMatchObject(
        [409, 200, 403].map(status => ({
          action: "change-companion-sync",
          actor: OWNER_ID,
          status,
          revision: status === 200 ? saved.json().revision : null,
        })),
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("stores only bounded, metadata-free profile pictures and isolates them by signed-in account", async () => {
    const url = "/api/account/avatar";
    const ownerHeaders = { cookie: fixture.owner };
    const listenerHeaders = { cookie: fixture.listenerCookie };
    const upload = (headers: Record<string, string>, png: Buffer) =>
      fixture.app.inject({
        method: "PUT",
        url,
        headers,
        payload: { png: png.toString("base64") },
      });
    expect((await fixture.app.inject(url)).statusCode).toBe(401);
    expect((await upload({}, profilePng(1))).statusCode).toBe(401);
    expect((await upload({ ...ownerHeaders, origin: "https://other.test" }, profilePng(1))).statusCode).toBe(403);
    expect((await upload(ownerHeaders, Buffer.from("<svg/>"))).statusCode).toBe(400);
    expect((await upload(ownerHeaders, profilePng(1, 129))).statusCode).toBe(400);
    expect((await upload(ownerHeaders, profilePng(1, 128, 512))).statusCode).toBe(400);
    expect((await upload(ownerHeaders, Buffer.alloc(100_000))).statusCode).toBe(413);
    const save = await upload(ownerHeaders, profilePng(1));
    expect(save.statusCode).toBe(200);
    const ownerAvatar = await fixture.app.inject({ url, headers: ownerHeaders });
    expect(ownerAvatar.headers).toMatchObject({
      "content-type": "image/png",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      "cross-origin-resource-policy": "same-origin",
    });
    expect(ownerAvatar.rawPayload.includes(Buffer.from("tEXt"))).toBe(false);
    expect((await fixture.app.inject({ url: url + "?accountId=owner", headers: listenerHeaders })).statusCode).toBe(
      404,
    );
    expect((await upload(listenerHeaders, profilePng(2))).statusCode).toBe(200);
    const listenerAvatar = await fixture.app.inject({ url: url + "?accountId=owner", headers: listenerHeaders });
    expect(listenerAvatar.statusCode).toBe(200);
    expect(listenerAvatar.rawPayload).not.toEqual(ownerAvatar.rawPayload);
    const status = (await fixture.app.inject({ url: "/api/setup/status", headers: ownerHeaders })).json();
    expect(status.account.avatarVersion).toBe(save.json().version);
    expect((await fixture.app.inject({ method: "DELETE", url, headers: ownerHeaders })).statusCode).toBe(204);
    expect((await fixture.app.inject({ url, headers: ownerHeaders })).statusCode).toBe(404);
    expect((await fixture.app.inject({ url, headers: listenerHeaders })).rawPayload).toEqual(listenerAvatar.rawPayload);
  });

  it("does not expose server settings, the owner catalog, TV commands, or cached audio to listeners", async () => {
    const status = (
      await fixture.app.inject({ url: "/api/setup/status", headers: { cookie: fixture.listenerCookie } })
    ).json();
    expect(status.account).toEqual({
      id: fixture.listener.id,
      username: "Separate Login",
      role: "listener",
      owner: false,
      canBrowse: true,
    });
    expect(status.draft.emby.url).toBe("");
    for (const [method, url] of [
      ["GET", "/api/admin/accounts"],
      ["POST", "/api/library/refresh"],
      ["GET", "/api/audio/files/known.m4a"],
      ["GET", "/api/setup/media-server/options"],
      ["POST", "/api/session/known/control"],
      ["POST", "/api/session/known/prepare"],
      ["GET", "/api/setup/companion-inventory"],
      ["PUT", "/api/setup/companion-inventory"],
      ["GET", "/api/setup/companion-sync"],
      ["PUT", "/api/setup/companion-sync"],
      ["GET", "/api/setup/arr-connections"],
      ["PUT", "/api/setup/arr-connections"],
      ["POST", "/api/setup/arr-connections/test"],
      ["GET", "/api/setup/companion-search"],
      ["POST", "/api/setup/companion-search"],
      ["GET", "/api/setup/search-schedule"],
      ["PUT", "/api/setup/search-schedule"],
      ["POST", "/api/setup/search-schedule"],
    ] as const) {
      const denied = await fixture.app.inject({ method, url, headers: { cookie: fixture.listenerCookie } });
      expect(denied.statusCode, url).toBe(403);
    }
    expect((await fixture.app.inject({ url: "/api/admin/accounts" })).statusCode).toBe(401);
    expect((await fixture.app.inject({ url: "/api/library", headers: { cookie: fixture.owner } })).statusCode).toBe(
      200,
    );
  });

  it("requires an account to read or change playback preferences", async () => {
    const url = "/api/preferences/playback";
    expect((await fixture.app.inject({ url })).statusCode).toBe(401);
    expect((await fixture.app.inject({ method: "POST", url, payload: { primaryLanguage: "fra" } })).statusCode).toBe(
      401,
    );
    expect((await fixture.app.inject({ url, headers: { cookie: fixture.owner } })).json()).toMatchObject({
      primaryLanguage: "spa",
    });
  });
});
