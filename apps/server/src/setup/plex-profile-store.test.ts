import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { plexProfile } from "../plex-profile.js";
import { AccountStore } from "./accounts.js";
import { openPlexProfile } from "./plex-profile-cipher.js";

it("persists an encrypted credential scoped to the account and server and removes it on relink", async () => {
  const folder = await mkdtemp(path.join(os.tmpdir(), "hearalong-plex-link-"));
  const file = path.join(folder, "accounts.sqlite");
  const key = randomBytes(32).toString("base64url");
  const profile = {
    userId: "73",
    name: "Fixture profile",
    token: "synthetic-per-listener-token",
    clientId: "fixture-client",
  };
  let db = new AccountStore(file, () => key);
  try {
    const user = db.create(
      "Fixture Listener",
      "listener",
      { embyUserId: profile.userId, embyDeviceId: null, grantSource: "main-plex", plex: profile },
      { hash: "unused", salt: "unused" },
    );
    expect(JSON.stringify(user)).not.toContain(profile.token);
    const inspect = new DatabaseSync(file, { readOnly: true });
    try {
      const stored = inspect
        .prepare("SELECT plex_profile FROM account_media_grants WHERE account_id = ?")
        .get(user.id)?.plex_profile;
      expect(typeof stored).toBe("string");
      expect(stored).not.toContain(profile.token);
      expect(openPlexProfile(String(stored), key, user.id, "another-server")).toBeUndefined();
      expect(openPlexProfile(String(stored), key, "another-listener", "main-plex")).toBeUndefined();
      db.close();
      db = new AccountStore(file, () => key);
      expect(plexProfile(db.forMediaServer(db.account(user.id)!, "main-plex"))).toEqual(profile);
      expect(db.forMediaServer(db.account(user.id)!, "another-server").embyUserId).toBeNull();
      db.linkListener(user.id, { grantSource: "main-plex", embyUserId: null, embyDeviceId: "test-player" });
      expect(
        inspect.prepare("SELECT plex_profile FROM account_media_grants WHERE account_id = ?").get(user.id)
          ?.plex_profile,
      ).toBeNull();
    } finally {
      inspect.close();
    }
  } finally {
    db.close();
    await rm(folder, { recursive: true, force: true });
  }
});
