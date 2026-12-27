import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { applyPersistentRuntime } from "../config.js";
import { withMediaServer } from "../media-server-scope.js";
import { embyConnection } from "../emby-connection.js";
import { openPrivateDatabase } from "../private-database.js";
import { AccountStore } from "./accounts.js";
import { MediaServerRemovals } from "./media-server-removal.js";
import { checkPrimaryMediaServer } from "./media-servers.js";
import { SetupStore, readSetupPair } from "./store.js";
import { SetupService } from "./service.js";

const logger = { info() {}, warn() {} };

it("reconciles the shared preparation contract as soon as a secondary media folder is saved or removed", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "hearalong-secondary-policy-"));
  const filename = path.join(dir, "worker-policy.json");
  const store = new SetupStore(path.join(dir, "config"));
  const id = randomUUID();
  const url = "https://extra.fixture";
  const accounts = new AccountStore(path.join(dir, "accounts.sqlite"));
  const readPolicy = async () => JSON.parse(await readFile(filename, "utf8")).preparation;
  try {
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", filename);
    vi.stubEnv(
      "HEARALONG_PREPARATION_MAPPINGS",
      JSON.stringify([
        {
          normalPath: dir,
          canonicalPath: "/library",
          companionCanonicalPath: "/companion",
          companionPath: "/alternate",
          overlayPath: "/overlay",
          mediaType: "movie",
          outputGroup: "Media",
        },
      ]),
    );
    await store.initialize(logger);
    await store.update(({ configuration, secrets }) => {
      configuration.mediaServers = [
        {
          id,
          url,
          serverName: "Extra",
          serverId: "extra-server",
          provider: "emby",
          access: configuration.access,
          mediaPaths: [],
        },
      ];
      secrets.mediaServerKeys = { [id]: "fixture-key" };
    });
    expect(await readPolicy()).toMatchObject({ mappingError: "normalPath" });
    await withMediaServer(store, id, () =>
      new SetupService(store).mediaPaths([
        { embyPath: "/extra-library", containerPath: dir, alignedAudioGroup: "Media" },
      ]),
    );
    expect(await readPolicy()).toMatchObject({ mappings: [{ normalPath: dir, canonicalPath: "/library" }] });
    await new MediaServerRemovals(store, accounts).disconnect(id, url, () => {});
    expect(await readPolicy()).toMatchObject({ mappingError: "normalPath" });
  } finally {
    accounts.close();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});

it.each(["sqlite", "interrupted"] as const)(
  "finishes a durable removal after %s grant cleanup stops",
  async failure => {
    const dir = await mkdtemp(path.join(tmpdir(), "hearalong-removal-"));
    const filename = path.join(dir, "accounts.sqlite");
    let accounts: AccountStore | undefined;
    try {
      let store = new SetupStore(dir);
      await store.initialize(logger);
      const url = "https://removed.fixture";
      const serverId = "removed-server-identity";
      const source = embyConnection("emby", url, "", serverId).grantSource;
      const other = embyConnection("emby", "https://other.fixture", "", "another-server").grantSource;
      const additionalId = randomUUID();
      await store.update(({ configuration, secrets }) => {
        configuration.mediaServers = [
          {
            id: additionalId,
            url,
            serverName: "Removed",
            serverId,
            provider: "emby",
            access: configuration.access,
            mediaPaths: [],
          },
        ];
        secrets.mediaServerKeys = { [additionalId]: "isolated-key" };
      });
      accounts = new AccountStore(filename);
      const listener = accounts.create(
        "Listener",
        "listener",
        { grantSource: source, embyUserId: "profile", embyDeviceId: null },
        { salt: "fixture-salt", hash: "fixture-hash" },
      );
      accounts.linkListener(listener.id, { grantSource: other, embyUserId: "other-profile", embyDeviceId: null });
      const database = (sql: string) => {
        const db = openPrivateDatabase(filename);
        try {
          db.exec(sql);
        } finally {
          db.close();
        }
      };
      if (failure === "sqlite")
        database(
          "CREATE TRIGGER closed_writer BEFORE DELETE ON account_media_grants BEGIN SELECT RAISE(ABORT, 'Fixture write failure'); END",
        );
      else
        vi.spyOn(accounts, "revokeMediaServerGrants").mockImplementationOnce(() => {
          throw new Error("Stopped between writes.");
        });
      const retire = vi.fn(async () => {});
      await expect(
        new MediaServerRemovals(store, accounts, retire).disconnect(additionalId, url, () => {}),
      ).rejects.toThrow("Media server cleanup is incomplete");
      expect(retire).not.toHaveBeenCalled();
      const disk = await readSetupPair(dir);
      expect(disk.configuration.mediaServers).toEqual([]);
      expect(disk.configuration.pendingMediaServerRemovals).toEqual([{ id: additionalId, grantSource: source }]);
      expect(disk.secrets.mediaServerKeys?.[additionalId]).toBeUndefined();
      expect(() => checkPrimaryMediaServer(disk.configuration, "emby", url, serverId)).toThrow("before reconnecting");
      expect(accounts.forMediaServer(listener, source).grantSource).toBe(source);

      accounts.close();
      accounts = undefined;
      store = new SetupStore(dir);
      await store.initialize(logger);
      accounts = new AccountStore(filename);
      if (failure === "sqlite") database("DROP TRIGGER closed_writer");
      await new MediaServerRemovals(store, accounts, retire).finishPending();
      expect(retire).toHaveBeenCalledExactlyOnceWith(additionalId);
      expect((await readSetupPair(dir)).configuration.pendingMediaServerRemovals).toBeUndefined();
      expect(() => checkPrimaryMediaServer(store.configuration, "emby", url, serverId)).not.toThrow();
      expect(accounts.forMediaServer(listener, source).grantSource).toBeNull();
      expect(accounts.forMediaServer(listener, other).embyUserId).toBe("other-profile");
    } finally {
      accounts?.close();
      applyPersistentRuntime({ setupComplete: false, embyUrl: "", embyApiKey: "", embyUserId: "", mediaServerId: "" });
      await rm(dir, { recursive: true, force: true });
    }
  },
);
