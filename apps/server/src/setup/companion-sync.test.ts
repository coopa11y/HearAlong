import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readCompanionSync, saveCompanionSync, syncIssuePage, SyncConflict } from "./companion-sync.js";

const radarr = { pin: "a".repeat(64), profileId: 7, ongoing: true, backfill: false };
const sonarr = { ...radarr, pin: "b".repeat(64), ongoing: false, backfill: true };
const profiles = [{ id: 7, name: "Companion" }];
const now = () => Math.floor(Date.now() / 1000);
const pair = (pin: string) => ({
  pin,
  profiles,
  state: "disabled",
  checkedAt: now(),
  added: 1,
  updated: 2,
  skipped: 3,
  failed: 0,
});
const update = (options: unknown, expectedRevision: string | null = null) => ({ options, expectedRevision });
const save = (options: unknown, expectedRevision: string | null = null) =>
  saveCompanionSync(update(options, expectedRevision), () => {});

let root: string;
let policy: string;
let status: string;
async function publish(overrides = {}, enabled = true) {
  const pairs = { radarr: { ...pair(radarr.pin), ...overrides }, sonarr: pair(sonarr.pin) };
  await writeFile(status, JSON.stringify({ version: 1, enabled, pairs }));
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hearalong-companion-sync-"));
  await mkdir(join(root, "state"));
  policy = join(root, "companion-sync.json");
  status = join(root, "state", "companion-sync.json");
  vi.stubEnv("HEARALONG_INVENTORY_POLICY_FILE", join(root, "inventory.json"));
  vi.stubEnv("HEARALONG_INVENTORY_DB", join(root, "state", "inventory.sqlite"));
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", undefined);
  vi.stubEnv("HEARALONG_COMPANION_SYNC", "1");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

it("requires both deployment switches and a connected, enabled plugin before granting sync access", async () => {
  expect(await readCompanionSync()).toEqual({ enabled: false, options: {}, revision: null, pairs: {} });
  await expect(save({ radarr })).rejects.toThrow(SyncConflict);
  await publish({}, false);
  await expect(save({ radarr })).rejects.toThrow(SyncConflict);
  await publish();
  vi.stubEnv("HEARALONG_COMPANION_SYNC", "0");
  await expect(save({ radarr })).rejects.toThrow(SyncConflict);
  vi.stubEnv("HEARALONG_COMPANION_SYNC", "1");
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", join(root, "plugins.json"));
  vi.stubEnv("HEARALONG_ARR_STATE_PATH", join(root, "state", "automation.json"));
  const installationId = "c".repeat(32);
  const plugin = (arr: boolean) =>
    writeFile(
      join(root, "plugins.json"),
      JSON.stringify({
        version: 1,
        installationId,
        enabled: { arr, preparation: false },
      }),
    );
  await plugin(true);
  await expect(save({ radarr })).rejects.toThrow(SyncConflict);
  await writeFile(
    join(root, "state", "plugin-heartbeat.json"),
    JSON.stringify({
      version: 1,
      id: "hearalong.arr",
      capability: "arr",
      timestamp: Date.now(),
      policyMode: "managed",
      installationId,
    }),
  );
  await plugin(false);
  await expect(save({ radarr })).rejects.toThrow(SyncConflict);
  await plugin(true);
  const saved = await save({ radarr, sonarr });
  expect(JSON.parse(await readFile(policy, "utf8"))).toEqual({ version: 1, ...saved });
  expect(await readCompanionSync()).toMatchObject({
    enabled: true,
    options: { radarr, sonarr },
    revision: saved.revision,
  });
});

it("reads a bounded issue page only for the active report and configured pair", async () => {
  const revision = "f".repeat(64);
  await publish({ issueRevision: revision, failed: 3011 });
  const db = new DatabaseSync(join(root, "state", "companion-sync-radarr.sqlite"));
  try {
    db.exec(`CREATE TABLE snapshot (revision TEXT);
      CREATE TABLE issues (position INTEGER PRIMARY KEY, external INTEGER, label TEXT, reason TEXT, private TEXT);
      INSERT INTO snapshot VALUES ('${revision}');
      INSERT INTO issues VALUES (3010,42,'Fixture','monitor','not public');`);
    await expect(syncIssuePage("radarr", revision, 3010)).resolves.toEqual([
      { externalId: 42, title: "Fixture", reason: "monitor" },
    ]);
    await expect(syncIssuePage("sonarr", revision, 3010)).rejects.toThrow();
    await expect(syncIssuePage("../radarr", revision, 3010)).rejects.toThrow();
    db.exec("DELETE FROM snapshot");
    await expect(syncIssuePage("radarr", revision, 3010)).rejects.toThrow(SyncConflict);
  } finally {
    db.close();
  }
});

it("validates the entire option set and exposes only named profile and progress fields", async () => {
  await publish({
    private: "not public",
    profiles: [{ ...profiles[0], extra: "not public" }],
    issues: [
      { title: "Test", externalId: 13, reason: "add", apiKey: "not public" },
      { title: "not public", externalId: -3, reason: "invalid" },
    ],
  });
  const page = await readCompanionSync();
  expect(page.pairs.radarr?.issues).toEqual([{ title: "Test", externalId: 13, reason: "add" }]);
  expect(JSON.stringify(page)).not.toContain("not public");
  expect(page.pairs.radarr).toMatchObject({ pin: radarr.pin, profiles, added: 1 });
  for (const invalid of [
    null,
    [],
    { other: radarr },
    { radarr: null },
    { radarr: { ...radarr, search: true } },
    { radarr: { ...radarr, ongoing: false } },
    { radarr: { ...radarr, profileId: "7" } },
    { radarr: { ...radarr, ongoing: 1 } },
    { radarr: { ...radarr, pin: "not a pin" } },
  ]) {
    await expect(save(invalid)).rejects.toThrow("Invalid");
  }
  await expect(saveCompanionSync({ ...update({ radarr }), search: true }, () => {})).rejects.toThrow("Invalid");
  await expect(save({ radarr, sonarr: { ...sonarr, profileId: 8 } })).rejects.toThrow(SyncConflict);
  await expect(save({ radarr: { ...radarr, pin: sonarr.pin } })).rejects.toThrow(SyncConflict);
  expect((await readCompanionSync()).revision).toBeNull();
});

it("rejects unsafe activations but permits disabling a pair even during an outage", async () => {
  for (const bad of [
    { checkedAt: now() - 181 },
    { checkedAt: now() + 60 },
    { state: "unavailable" },
    { profiles: [profiles[0], profiles[0]] },
    { failed: -1 },
    { profiles: [] },
  ]) {
    await publish(bad);
    await expect(save({ radarr })).rejects.toThrow(SyncConflict);
  }
  await publish();
  const first = await save({ radarr });
  await publish({ checkedAt: now() - 600 });
  expect((await readCompanionSync()).pairs.radarr).toMatchObject({ state: "unavailable", profiles: [] });
  const both = await save({ radarr, sonarr }, first.revision);
  await writeFile(status, "not JSON");
  await expect(save({ radarr: { ...radarr, backfill: true } }, both.revision)).rejects.toThrow(SyncConflict);
  const reduced = await save({ radarr }, both.revision);
  vi.stubEnv("HEARALONG_COMPANION_SYNC", "0");
  await save({}, reduced.revision);
  expect((await readCompanionSync()).options).toEqual({});
});

it("serializes saves, checks authority at commit and rejects stale tabs after deactivation", async () => {
  await publish();
  await expect(
    saveCompanionSync(update({ radarr }), () => {
      throw new Error("Access changed");
    }),
  ).rejects.toThrow("Access changed");
  const saves = await Promise.allSettled([save({ radarr }), save({ sonarr })]);
  expect(saves.map(item => item.status)).toEqual(["fulfilled", "rejected"]);
  const active = await readCompanionSync();
  await save({}, active.revision);
  await expect(save({ radarr, sonarr }, active.revision)).rejects.toThrow(SyncConflict);
  expect((await readCompanionSync()).options).toEqual({});
});

it("allows narrowing offline access, never changing a target or switching modes", async () => {
  await publish();
  const both = await save({ radarr: { ...radarr, backfill: true } });
  await rm(status);
  const one = await save({ radarr }, both.revision);
  for (const changed of [{ profileId: 8 }, { pin: sonarr.pin }, { ongoing: false, backfill: true }]) {
    await expect(save({ radarr: { ...radarr, ...changed } }, one.revision)).rejects.toThrow(SyncConflict);
  }
  await save({}, one.revision);
  expect((await readCompanionSync()).options).toEqual({});
});

it("does not replace a corrupt policy or write into a shared state directory", async () => {
  await publish();
  await writeFile(policy, JSON.stringify({ version: 1, options: { radarr } }));
  await expect(save({ sonarr })).rejects.toThrow("Invalid catalog sync policy");
  expect(JSON.parse(await readFile(policy, "utf8"))).toEqual({ version: 1, options: { radarr } });
  vi.stubEnv("HEARALONG_INVENTORY_POLICY_FILE", join(root, "state", "inventory.json"));
  await expect(save({ sonarr })).rejects.toThrow(SyncConflict);
});
