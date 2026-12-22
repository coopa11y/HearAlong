import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { FastifyReply, FastifyRequest } from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SetupAuth } from "./auth.js";
import { hashSecret } from "./password-test-support.js";
import { SetupStore } from "./store.js";
import { AccountStore } from "./accounts.js";
import { SetupService } from "./service.js";

const temporaryRoots: string[] = [];

async function store(): Promise<SetupStore> {
  const root = await mkdtemp(path.join(tmpdir(), "hearalong-auth-"));
  temporaryRoots.push(root);
  const value = new SetupStore(root);
  await value.initialize({ info: () => undefined, warn: () => undefined });
  const digest = hashSecret("correct horse battery staple");
  value.configuration.owner.name = "Owner";
  value.secrets.ownerPasswordSalt = digest.salt;
  value.secrets.ownerPasswordHash = digest.hash;
  await value.save();
  return value;
}

function request(cookie?: string): FastifyRequest {
  return {
    headers: cookie ? { cookie, "x-forwarded-proto": "https" } : { "x-forwarded-proto": "https" },
    protocol: "https",
    ip: "127.0.0.1",
  } as unknown as FastifyRequest;
}

function reply(): FastifyReply & { header: ReturnType<typeof vi.fn> } {
  const result = { header: vi.fn() };
  result.header.mockReturnValue(result);
  return result as unknown as FastifyReply & { header: ReturnType<typeof vi.fn> };
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe("owner device sessions", () => {
  it("expires claims, rotates on restart, and invalidates the code after ownership is claimed", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-auth-claim-"));
    temporaryRoots.push(root);
    const logger = { info: vi.fn(), warn: vi.fn() };
    const value = new SetupStore(root);
    const filename = path.join(root, "setup-code");
    const accounts = new AccountStore(":memory:");
    try {
      await value.initialize(logger);
      const code = (await readFile(filename, "utf8")).trim();
      const auth = new SetupAuth(value, accounts);
      const response = reply();
      expect(await auth.unlock(request(), response, code.toLowerCase())).toBe(true);
      const cookie = String(response.header.mock.calls[0]?.[1]).split(";")[0];
      expect(auth.isClaim(request(cookie))).toBe(true);
      value.secrets.setupCodeExpiresAt = Date.now() - 1;
      await value.save();
      expect(await auth.unlock(request(), reply(), code)).toBe(false);
      expect(auth.isClaim(request(cookie))).toBe(false);
      const reopened = new SetupStore(root);
      await reopened.initialize(logger);
      const fresh = (await readFile(filename, "utf8")).trim();
      const freshAuth = new SetupAuth(reopened, accounts);
      expect(fresh).not.toBe(code);
      expect(freshAuth.isClaim(request(cookie))).toBe(false);
      expect(await freshAuth.unlock(request(), reply(), fresh)).toBe(true);
      await new SetupService(reopened).security("Owner", "fixture-owner-1234");
      expect(await freshAuth.unlock(request(), reply(), fresh)).toBe(false);
      await expect(readFile(filename, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      expect(JSON.stringify(logger.info.mock.calls)).not.toContain(fresh);
    } finally {
      accounts.close();
    }
  });

  it("issues a secure remembered cookie only on request and retains it across a server restart", async () => {
    const value = await store();
    const database = path.join(value.root, "accounts.sqlite");
    const original = new AccountStore(database);
    const first = new SetupAuth(value, original);
    const response = reply();
    expect(await first.login(request(), response, "Owner", "correct horse battery staple", true)).toBe("authorized");
    const cookie = String(response.header.mock.calls[0]?.[1]);
    expect(cookie).toContain("Max-Age=2592000");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Strict");
    expect(cookie).toContain("Secure");

    const pair = cookie.split(";", 1)[0];
    original.close();
    const reopened = new AccountStore(database);
    try {
      expect(new SetupAuth(value, reopened).account(request(pair))?.owner).toBe(true);
    } finally {
      reopened.close();
    }
  });

  it("never extends the original session and rejects it after the owner credential is persisted", async () => {
    const value = await store();
    const accounts = new AccountStore(":memory:");
    const timestamp = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(timestamp);
    try {
      const auth = new SetupAuth(value, accounts);
      const initial = reply();
      await auth.login(request(), initial, "Owner", "correct horse battery staple", true);
      const cookie = String(initial.header.mock.calls[0]?.[1]).split(";")[0];
      clock.mockReturnValue(timestamp + 29 * 86_400_000);
      expect(auth.account(request(cookie))?.owner).toBe(true);
      clock.mockReturnValue(timestamp + 31 * 86_400_000);
      expect(auth.account(request(cookie))).toBeNull();
      clock.mockReturnValue(timestamp + 29 * 86_400_000);
      await new SetupService(value).security("Owner", "second-owner-fixture-password");
      const reopened = new SetupStore(value.root);
      await reopened.initialize({ info() {}, warn() {} });
      // Explicit post-save session cleanup did not run in this scenario.
      expect(new SetupAuth(reopened, accounts).account(request(cookie))).toBeNull();
    } finally {
      clock.mockRestore();
      accounts.close();
    }
  });

  it("rolls a managed password reset back if its session revocation fails", async () => {
    const value = await store();
    const filename = path.join(value.root, "accounts.sqlite");
    const accounts = new AccountStore(filename);
    const control = new DatabaseSync(filename);
    try {
      const original = hashSecret("original-fixture-password");
      const account = accounts.create(
        "Fixture Account",
        "listener",
        { embyUserId: null, embyDeviceId: null },
        original,
      );
      const token = accounts.issueSession(account.id, Date.now() + 60_000);
      control.exec(
        "CREATE TRIGGER fixture_reset_failure BEFORE DELETE ON account_sessions BEGIN SELECT RAISE(ABORT,'fixture'); END",
      );
      const replacement = hashSecret("new-fixture-password");
      expect(() => accounts.setPassword(account.id, replacement)).toThrow("fixture");
      expect(accounts.credentials(account.username)?.digest).toEqual(original);
      expect(accounts.session(token)?.accountId).toBe(account.id);
      control.exec("DROP TRIGGER fixture_reset_failure");
      accounts.setPassword(account.id, replacement);
      expect(accounts.credentials(account.username)?.digest).toEqual(replacement);
      expect(accounts.session(token)).toBeNull();
    } finally {
      control.close();
      accounts.close();
    }
  });

  it("rejects a modified cookie and clears the cookie on sign out", async () => {
    const value = await store();
    const accounts = new AccountStore(":memory:");
    const auth = new SetupAuth(value, accounts);
    const loginReply = reply();
    await auth.login(request(), loginReply, "Owner", "correct horse battery staple");
    const pair = String(loginReply.header.mock.calls[0]?.[1]).split(";", 1)[0] ?? "";
    expect(auth.account(request(`${pair}x`))).toBeNull();
    expect(auth.account(request("hearalong_owner=%broken"))).toBeNull();

    const logoutReply = reply();
    auth.logout(request(pair), logoutReply);
    expect(String(logoutReply.header.mock.calls[0]?.[1])).toContain("Max-Age=0");
    expect(auth.account(request(pair))).toBeNull();
    accounts.close();
  });

  it("temporarily blocks repeated incorrect passwords", async () => {
    const accounts = new AccountStore(":memory:");
    const auth = new SetupAuth(await store(), accounts);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(await auth.login(request(), reply(), "Owner", "wrong password")).toBe("invalid");
    }
    expect(await auth.login(request(), reply(), "Owner", "correct horse battery staple")).toBe("blocked");
    accounts.close();
  });

  it("shares a persistent account budget across source addresses and upgrades the old digest after cooldown", async () => {
    const value = await store();
    const filename = path.join(value.root, "accounts.sqlite");
    const first = new AccountStore(filename);
    const stamp = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(stamp);
    const from = (ip: string) => ({ ...request(), ip }) as FastifyRequest;
    try {
      const auth = new SetupAuth(value, first);
      for (let index = 0; index < 5; index++) {
        expect(await auth.login(from("192.0.2." + index), reply(), "Owner", "fixture-invalid")).toBe("invalid");
      }
    } finally {
      first.close();
    }
    const restarted = new AccountStore(filename);
    try {
      const auth = new SetupAuth(value, restarted);
      expect(await auth.login(from("192.0.2.100"), reply(), "owner", "correct horse battery staple")).toBe("blocked");
      expect(auth.signInRetryAfter(from("192.0.2.100"), "owner")).toBe(60);
      clock.mockReturnValue(stamp + 61_000);
      expect(await auth.login(from("192.0.2.100"), reply(), "owner", "correct horse battery staple")).toBe(
        "authorized",
      );
      expect(value.secrets.ownerPasswordSalt).toMatch(/^scrypt-v2:/);
    } finally {
      restarted.close();
      clock.mockRestore();
    }
  });

  it("backs off personal password confirmation and accepts it after cooldown", async () => {
    const value = await store();
    const accounts = new AccountStore(":memory:");
    const account = accounts.create(
      "Fixture listener",
      "listener",
      { embyUserId: null, embyDeviceId: null },
      hashSecret("fixture-original"),
    );
    const auth = new SetupAuth(value, accounts);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const response = reply();
      auth.issueSession(request(), response, account.id);
      const cookie = String(response.header.mock.calls[0]?.[1]).split(";")[0];
      for (let i = 0; i < 5; i++)
        expect(await auth.reauthenticate(request(cookie), account, "fixture-wrong")).toBe("invalid");
      expect(await auth.reauthenticate(request(cookie), account, "fixture-original")).toBe("blocked");
      clock.mockReturnValue(now + 61_000);
      expect(await auth.reauthenticate(request(cookie), account, "fixture-original")).toBe("authorized");
    } finally {
      clock.mockRestore();
      accounts.close();
    }
  });
});
