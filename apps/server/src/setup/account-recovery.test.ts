import { accountFixture, ownerPassword, listenerPassword } from "./account-routes-test-support.js";
import { describe, expect, it, vi } from "vitest";
import { OWNER_ID } from "./accounts.js";
import { hashSecret } from "./password-test-support.js";

describe("account recovery", () => {
  const fixture = accountFixture();

  it("attributes successful sign-ins to the verified account, not the previous session", async () => {
    expect(fixture.db.recentSecurityEvents().slice(0, 2)).toMatchObject([
      { action: "sign-in", actor: fixture.listener.id, target: fixture.listener.id, status: 204 },
      { action: "sign-in", actor: OWNER_ID, target: OWNER_ID, status: 204 },
    ]);
    const results = [];
    for (const password of ["fixture-invalid-password", listenerPassword]) {
      results.push(
        await fixture.app.inject({
          method: "POST",
          url: "/api/setup/login",
          headers: { cookie: fixture.owner },
          payload: { username: fixture.listener.username, password },
        }),
      );
    }
    expect(results.map(result => result.statusCode)).toEqual([401, 204]);
    expect(fixture.db.recentSecurityEvents().slice(0, 2)).toMatchObject([
      { action: "sign-in", actor: fixture.listener.id, target: fixture.listener.id, status: 204 },
      { action: "sign-in", actor: null, target: null, status: 401 },
    ]);
    expect(JSON.stringify(fixture.db.recentSecurityEvents())).not.toContain(listenerPassword);
  });

  it("requires owner confirmation to reset an administrator and records both decisions without credentials", async () => {
    const target = fixture.db.create(
      "Fixture administrator",
      "admin",
      { embyUserId: null, embyDeviceId: null },
      hashSecret("old-fixture-password"),
    );
    const targetUrl = "/api/admin/accounts/" + target.id;
    const payload = { password: "new-administrator-fixture-password" };
    const headers = { cookie: fixture.owner };
    expect((await fixture.app.inject({ method: "PATCH", url: targetUrl, headers, payload })).statusCode).toBe(403);
    expect(
      (
        await fixture.app.inject({
          method: "PATCH",
          url: targetUrl,
          headers,
          payload: { ...payload, currentOwnerPassword: ownerPassword },
        })
      ).statusCode,
    ).toBe(200);
    const events = fixture.db.recentSecurityEvents().filter(row => row.action === "reset-managed-password");
    expect(events).toEqual([
      expect.objectContaining({ actor: "owner", target: target.id, status: 200 }),
      expect.objectContaining({ actor: "owner", target: target.id, status: 403 }),
    ]);
    expect(JSON.stringify(events)).not.toContain(payload.password);
    expect(JSON.stringify(events)).not.toContain(ownerPassword);
  });

  it("requires the owner's current password before replacing an existing owner", async () => {
    const authHeaders = { cookie: fixture.owner };
    for (const currentPassword of [undefined, "wrong-password"]) {
      const result = await fixture.app.inject({
        method: "POST",
        url: "/api/setup/security",
        headers: authHeaders,
        payload: { currentPassword, ownerName: "Replacement", password: "new-fixture-password" },
      });
      expect(result.statusCode).toBe(403);
      expect(
        (await fixture.app.inject({ url: "/api/setup/status", headers: authHeaders })).json().account.username,
      ).toBe("Test Owner");
    }
    const rotated = await fixture.app.inject({
      method: "POST",
      url: "/api/setup/security",
      headers: authHeaders,
      payload: { currentPassword: ownerPassword, ownerName: "Replacement", password: "new-fixture-password" },
    });
    expect(rotated.statusCode).toBe(200);
    expect((await fixture.app.inject({ url: "/api/setup/status", headers: authHeaders })).json().locked).toBe(true);
    expect((await fixture.login("Test Owner", ownerPassword)).statusCode).toBe(401);
    expect((await fixture.login("Replacement", "new-fixture-password")).statusCode).toBe(204);
  });

  it("isolates personal preferences and history even if a request sends another account ID", async () => {
    fixture.db.history.record(OWNER_ID, { itemId: "private", title: "Owner history", subtitle: null });
    fixture.db.history.record(fixture.listener.id, { itemId: "listener", title: "Listener history", subtitle: null });
    const prefs = await fixture.app.inject({
      method: "POST",
      url: "/api/preferences/playback",
      headers: { cookie: fixture.listenerCookie },
      payload: { accountId: OWNER_ID, nextEpisodeBehavior: "ask", primaryLanguage: "fra" },
    });
    expect(prefs.json()).toEqual({ nextEpisodeBehavior: "ask", primaryLanguage: "fra" });
    expect(
      (await fixture.app.inject({ url: "/api/preferences/playback", headers: { cookie: fixture.owner } })).json(),
    ).toEqual({ nextEpisodeBehavior: "stop", primaryLanguage: "spa" });
    expect(
      (
        await fixture.app.inject({
          url: "/api/account/history?accountId=owner",
          headers: { cookie: fixture.listenerCookie },
        })
      ).json(),
    ).toMatchObject([{ title: "Listener history" }]);
    expect(
      (
        await fixture.app.inject({
          method: "DELETE",
          url: "/api/account/history",
          headers: { cookie: fixture.listenerCookie },
        })
      ).statusCode,
    ).toBe(204);
    expect(fixture.db.history.list(OWNER_ID)).toHaveLength(1);
    expect(fixture.db.history.list(fixture.listener.id)).toEqual([]);
  });

  it("blocks cross-origin writes and revokes sessions on disable, reset, and logout", async () => {
    const action = (payload: object, headers: Record<string, string> = {}) =>
      fixture.app.inject({
        method: "PATCH",
        url: `/api/admin/accounts/${fixture.listener.id}`,
        headers: { cookie: fixture.owner, ...headers },
        payload,
      });
    expect((await action({ enabled: false }, { origin: "https://different.example" })).statusCode).toBe(403);
    expect((await action({ enabled: false })).statusCode).toBe(200);
    expect(
      (await fixture.app.inject({ url: "/api/account/history", headers: { cookie: fixture.listenerCookie } }))
        .statusCode,
    ).toBe(401);
    expect((await action({ enabled: true })).statusCode).toBe(200);
    const preReset = fixture.cookie(await fixture.login(fixture.listener.username, listenerPassword));
    expect((await action({ password: "different-fixture-password" })).statusCode).toBe(200);
    expect((await fixture.app.inject({ url: "/api/account/history", headers: { cookie: preReset } })).statusCode).toBe(
      401,
    );
    const final = fixture.cookie(await fixture.login(fixture.listener.username, "different-fixture-password"));
    expect(
      (await fixture.app.inject({ method: "POST", url: "/api/auth/logout", headers: { cookie: final } })).statusCode,
    ).toBe(204);
    expect((await fixture.app.inject({ url: "/api/account/history", headers: { cookie: final } })).statusCode).toBe(
      401,
    );
  });

  it("uses one reset-only session until a temporary password is replaced, expires, or is superseded", async () => {
    const temporary = "first-fixture-temporary-password";
    const replacement = "second-fixture-temporary-password";
    const password = "personal-fixture-password";
    const change = (password: string, token = fixture.owner, extra: object = {}) =>
      fixture.app.inject({
        method: "PATCH",
        url: `/api/admin/accounts/${fixture.listener.id}`,
        headers: { cookie: token },
        payload: { password, ...extra },
      });
    const remembered = await fixture.app.inject({
      method: "POST",
      url: "/api/setup/login",
      payload: { username: "Test Owner", password: ownerPassword, remember: true },
    });
    expect(String(remembered.headers["set-cookie"])).toContain("Max-Age=2592000");
    expect((await change(temporary, fixture.cookie(remembered))).statusCode).toBe(403);
    const changed = await change(temporary, fixture.cookie(remembered), {
      currentAdminPassword: ownerPassword,
      enabled: true,
    });
    expect(changed.statusCode).toBe(200);
    const expiration = Date.parse(changed.json().temporaryPasswordExpiresAt);
    expect(expiration - Date.now()).toBeGreaterThan(23.99 * 60 * 60_000);
    expect(fixture.db.recentSecurityEvents().slice(0, 2)).toMatchObject([
      { action: "enable-managed-account", target: fixture.listener.id, status: 200 },
      { action: "reset-managed-password", target: fixture.listener.id, status: 200 },
    ]);
    const temporaryLogin = await fixture.login(fixture.listener.username, temporary);
    const first = { cookie: fixture.cookie(temporaryLogin) };
    expect(temporaryLogin.statusCode).toBe(204);
    expect(String(temporaryLogin.headers["set-cookie"])).not.toContain("Max-Age=");
    expect((await fixture.app.inject({ url: "/api/setup/status", headers: first })).json()).toMatchObject({
      locked: true,
      passwordResetRequired: true,
    });
    expect((await fixture.app.inject({ url: "/api/account/history", headers: first })).statusCode).toBe(401);
    expect((await fixture.app.inject({ url: "/api/library", headers: first })).statusCode).toBe(401);
    expect((await fixture.app.inject({ url: "/api/admin/accounts", headers: first })).statusCode).toBe(401);

    const secondChange = await change(replacement);
    expect(secondChange.statusCode).toBe(200);
    expect((await fixture.login(fixture.listener.username, temporary)).statusCode).toBe(401);
    const complete = (headers: { cookie: string }, password: string) =>
      fixture.app.inject({
        method: "POST",
        url: "/api/account/complete-reset",
        headers,
        payload: { password },
      });
    expect((await complete(first, password)).statusCode).toBe(401);
    const second = { cookie: fixture.cookie(await fixture.login(fixture.listener.username, replacement)) };
    expect((await complete(second, replacement)).statusCode).toBe(400);
    expect((await complete(second, password)).statusCode).toBe(204);
    expect((await complete(second, password)).statusCode).toBe(401);
    expect((await fixture.login(fixture.listener.username, replacement)).statusCode).toBe(401);
    const personal = await fixture.login(fixture.listener.username, password);
    expect(personal.statusCode).toBe(204);
    expect(
      (await fixture.app.inject({ url: "/api/account/history", headers: { cookie: fixture.cookie(personal) } }))
        .statusCode,
    ).toBe(200);
    expect(JSON.stringify(fixture.db.recentSecurityEvents())).not.toContain(replacement);
    const expires = await change(temporary);
    expect(expires.statusCode).toBe(200);
    const time = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expires.json().temporaryPasswordExpiresAt) + 1);
    try {
      expect((await fixture.login(fixture.listener.username, temporary)).statusCode).toBe(401);
    } finally {
      time.mockRestore();
    }
  });

  it("signs out other sessions of the active account, leaving this device and other accounts signed in", async () => {
    const other = fixture.cookie(await fixture.login(fixture.listener.username, listenerPassword));
    const headers = { cookie: fixture.listenerCookie };
    expect(
      (await fixture.app.inject({ method: "POST", url: "/api/account/sign-out-others", headers })).statusCode,
    ).toBe(204);
    expect((await fixture.app.inject({ url: "/api/account/history", headers })).statusCode).toBe(200);
    expect((await fixture.app.inject({ url: "/api/account/history", headers: { cookie: other } })).statusCode).toBe(
      401,
    );
    expect(
      (await fixture.app.inject({ url: "/api/account/history", headers: { cookie: fixture.owner } })).statusCode,
    ).toBe(200);
  });

  it("commits only one claim to a normalized login during concurrent creation and owner rename", async () => {
    const headers = { cookie: fixture.owner };
    const [rename, create] = await Promise.all([
      fixture.app.inject({
        method: "POST",
        url: "/api/setup/security",
        headers,
        payload: { ownerName: "Shared Name", currentPassword: ownerPassword, password: ownerPassword },
      }),
      fixture.app.inject({
        method: "POST",
        url: "/api/admin/accounts",
        headers,
        payload: { username: "shared name", password: listenerPassword, role: "listener", embyUserId: "emby-one" },
      }),
    ]);
    expect(Number(rename.statusCode === 200) + Number(create.statusCode === 201)).toBe(1);
    if (rename.statusCode === 200) {
      expect(fixture.db.credentials("shared name")).toBeNull();
      expect((await fixture.login("Shared Name", ownerPassword)).statusCode).toBe(204);
    } else {
      expect((await fixture.login("Test Owner", ownerPassword)).statusCode).toBe(204);
      expect((await fixture.login("shared name", listenerPassword)).statusCode).toBe(204);
    }
  });

  it("creates independently named accounts and does not allow a delegated admin to add another admin", async () => {
    const create = (payload: object, token = fixture.owner) =>
      fixture.app.inject({
        method: "POST",
        url: "/api/admin/accounts",
        headers: { cookie: token },
        payload: { password: ownerPassword, ...payload },
      });
    expect((await create({ username: "Guest TV", role: "listener", embyDeviceId: "shared" })).statusCode).toBe(201);
    expect((await create({ username: "Unstable TV", role: "listener", embyDeviceId: "unstable" })).statusCode).toBe(
      400,
    );
    expect((await create({ username: "SEPARATE LOGIN", role: "listener", embyUserId: "emby-one" })).statusCode).toBe(
      400,
    );
    expect((await create({ username: "Second Admin", role: "admin" })).statusCode).toBe(403);
    expect(
      (await create({ username: "Second Admin", role: "admin", currentOwnerPassword: ownerPassword })).statusCode,
    ).toBe(201);
    const delegated = fixture.cookie(await fixture.login("Second Admin", ownerPassword));
    expect((await create({ username: "Third Admin", role: "admin" }, delegated)).statusCode).toBe(403);
    expect(
      (
        await fixture.app.inject({
          method: "POST",
          url: "/api/setup/security",
          headers: { cookie: delegated },
          payload: {},
        })
      ).statusCode,
    ).toBe(403);
  });
});
