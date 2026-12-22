import { expect, it, vi } from "vitest";
import { AccountStore } from "./accounts.js";
import { hashSecret } from "./password-test-support.js";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

it("rolls back a disable or new listener grant if session revocation cannot commit", () => {
  const store = new AccountStore(":memory:");
  try {
    const listener = store.create(
      "Listener fixture",
      "listener",
      { embyUserId: "first", embyDeviceId: null, grantSource: "fixture-provider" },
      hashSecret("generated test input"),
    );
    const token = store.issueSession(listener.id, Date.now() + 60_000);
    const revoke = vi.spyOn(store, "revokeAll");
    revoke.mockImplementationOnce(() => {
      throw new Error("Simulated database failure");
    });
    expect(() => store.setEnabled(listener.id, false)).toThrow("Simulated database failure");
    expect(store.account(listener.id)?.enabled).toBe(true);
    expect(store.session(token)).not.toBeNull();
    revoke.mockImplementationOnce(() => {
      throw new Error("Simulated database failure");
    });
    expect(() =>
      store.linkListener(listener.id, { embyUserId: "next", embyDeviceId: null, grantSource: "fixture-provider" }),
    ).toThrow();
    expect(store.forMediaServer(store.account(listener.id)!, "fixture-provider").embyUserId).toBe("first");
    store.setEnabled(listener.id, false);
    store.setEnabled(listener.id, true);
    expect(store.session(token)).toBeNull();
  } finally {
    store.close();
  }
});

it("migrates legacy grants once and leaves no grant an older build could reactivate", async () => {
  const root = await mkdtemp(join(tmpdir(), "hearalong-grants-"));
  const filename = join(root, "accounts.sqlite");
  try {
    let store = new AccountStore(filename);
    const listener = store.create(
      "Listener fixture",
      "listener",
      { embyUserId: null, embyDeviceId: null },
      hashSecret("generated test input"),
    );
    store.close();
    const legacy = new DatabaseSync(filename);
    legacy
      .prepare("UPDATE accounts SET emby_user_id = ?, grant_source = ? WHERE id = ?")
      .run("legacy", "primary", listener.id);
    legacy.close();
    store = new AccountStore(filename);
    try {
      const account = store.account(listener.id)!;
      expect(account.embyUserId).toBeNull();
      expect(store.forMediaServer(account, "primary").embyUserId).toBe("legacy");
      store.revokeMediaGrant(account.id, "primary");
    } finally {
      store.close();
    }
    store = new AccountStore(filename);
    try {
      expect(store.forMediaServer(store.account(listener.id)!, "primary").embyUserId).toBeNull();
    } finally {
      store.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
