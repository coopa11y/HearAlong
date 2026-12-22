import { expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ArrConnectionConflict,
  arrConnectionSettings,
  parseArrConnectionEdits,
  queueArrConnections,
} from "./arr-connections.js";
import { cancelArrConnection, sweepArrIntake } from "./arr-intake.js";

const primary = { endpoint: "http://radarr:7878", libraryRoot: "/movies", key: "" };
const companion = { endpoint: "http://radarr-ad:7878", libraryRoot: "/movies", key: "" };

it("accepts no integrations or one complete pair", () => {
  expect(parseArrConnectionEdits({})).toEqual({});
  expect(parseArrConnectionEdits({ primary_radarr: primary, ad_radarr: companion })).toEqual({
    primary_radarr: primary,
    ad_radarr: companion,
  });
});

it("publishes one private pair update at a time and rejects stale editors", async () => {
  const root = await mkdtemp(join(tmpdir(), "hearalong-arr-edits-"));
  const intake = join(root, "intake");
  const controller = join(root, "controller");
  const state = join(root, "state");
  await Promise.all([intake, controller, state].map(directory => mkdir(directory)));
  vi.stubEnv("HEARALONG_ARR_SETTINGS_DIR", intake);
  vi.stubEnv("HEARALONG_ARR_STATE_PATH", join(state, "automation.json"));
  try {
    const patch = { kind: "radarr", expectedRevision: null, roles: { primary_radarr: primary, ad_radarr: companion } };
    const pending = join(intake, "pending.json");
    const checking = join(controller, "checking.json");
    await expect(queueArrConnections(patch, () => {})).rejects.toThrow("offline");
    await expect(readFile(pending)).rejects.toHaveProperty("code", "ENOENT");
    await writeFile(join(state, "arr-settings-heartbeat.json"), JSON.stringify({ version: 1, timestamp: Date.now() }));
    const cancelled = await queueArrConnections(patch, () => {});
    await expect(cancelArrConnection("0".repeat(36), () => {})).rejects.toBeInstanceOf(ArrConnectionConflict);
    await cancelArrConnection(cancelled, () => {});
    expect((await arrConnectionSettings()).lastDiscarded).toEqual({ revision: cancelled, result: "cancelled" });
    const expired = await queueArrConnections(patch, () => {});
    const old = new Date(Date.now() - 130_000);
    await utimes(pending, old, old);
    await sweepArrIntake();
    expect((await arrConnectionSettings()).lastDiscarded).toEqual({ revision: expired, result: "expired" });
    const results = await Promise.allSettled([
      queueArrConnections(patch, () => {}),
      queueArrConnections(patch, () => {}),
    ]);
    expect(results.filter(x => x.status === "fulfilled")).toHaveLength(1);
    const request = JSON.parse(await readFile(pending, "utf8"));
    expect(request).toMatchObject({ version: 2, ...patch });
    await writeFile(join(state, "arr-settings-pending.json"), JSON.stringify({ revision: request.revision }));
    await rename(pending, checking);
    expect((await arrConnectionSettings()).pendingRevision).toBe(request.revision);
    await expect(cancelArrConnection(request.revision, () => {})).rejects.toThrow("claimed");
    await expect(queueArrConnections(patch, () => {})).rejects.toBeInstanceOf(ArrConnectionConflict);
    await writeFile(
      join(state, "arr-settings-result.json"),
      JSON.stringify({ revision: request.revision, result: "applied" }),
    );
    await rm(checking);
    await expect(queueArrConnections(patch, () => {})).rejects.toThrow("another tab");
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});

it("rejects incomplete pairs, credentials in URLs, and path traversal", () => {
  expect(() => parseArrConnectionEdits({ primary_radarr: primary })).toThrow();
  for (const row of [
    { ...primary, endpoint: "https://user:password@radarr:7878" },
    { ...primary, endpoint: "http://radarr:7878/?token=fixture" },
    { ...primary, libraryRoot: "/movies/../other" },
  ]) {
    expect(() => parseArrConnectionEdits({ primary_radarr: row, ad_radarr: companion })).toThrow();
  }
});

it("only accepts fresh inventory consent for the last rejected pair, without exposing its proof", async () => {
  const root = await mkdtemp(join(tmpdir(), "hearalong-arr-reconnect-"));
  const intake = join(root, "intake");
  await mkdir(intake);
  vi.stubEnv("HEARALONG_ARR_SETTINGS_DIR", intake);
  vi.stubEnv("HEARALONG_ARR_STATE_PATH", join(root, "automation.json"));
  try {
    const revision = "12345678-1234-1234-1234-123456789abc";
    const update = {
      kind: "radarr",
      roles: { primary_radarr: primary, ad_radarr: companion },
      expectedRevision: revision,
      resetInventory: true,
    };
    const submit = (input: unknown) => queueArrConnections(input, () => {});
    const result = { revision, result: "rejected", inventoryConflict: "radarr" };
    await writeFile(join(root, "arr-settings-heartbeat.json"), JSON.stringify({ version: 1, timestamp: Date.now() }));
    await writeFile(
      join(root, "arr-settings-result.json"),
      JSON.stringify({ ...result, inventoryProof: "controller-only" }),
    );
    expect((await arrConnectionSettings()).lastResult).toEqual(result);
    await expect(submit({ ...update, expectedRevision: null })).rejects.toThrow("another tab");
    await expect(
      submit({ ...update, kind: "sonarr", roles: { primary_sonarr: primary, ad_sonarr: companion } }),
    ).rejects.toThrow("inventory");
    await expect(submit({ ...update, roles: {} })).rejects.toThrow("inventory");
    await expect(submit({ ...update, resetInventory: "true" })).rejects.toThrow("inventory");
    await submit(update);
    expect(JSON.parse(await readFile(join(intake, "pending.json"), "utf8"))).toMatchObject(update);
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
