import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defaultSearchSchedule, searchScheduleReasons, type SearchScheduleAction } from "@hearalong/shared";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { registerAccessPolicy } from "./account-routes.js";
import { AccountStore } from "./accounts.js";
import { SetupAuth } from "./auth.js";
import { registerSetupRoutes } from "./routes.js";
import { ScheduleConflict, searchSchedule } from "./search-schedule.js";
import { parseScheduleChange, ScheduleInputError } from "./search-schedule-validation.js";
import { registerSecurityAudit } from "./security-audit.js";
import { SetupStore } from "./store.js";

let root: string;
let db: DatabaseSync;
const movies = { ...defaultSearchSchedule, enabled: true, radarr: true };
const moviePin = "a".repeat(64);
const now = () => Math.floor(Date.now() / 1000);
const read = () => searchSchedule(() => {});
async function save(revision = "", options = movies) {
  const change = options.enabled ? { revision, options, approval: (await read()).approval } : { revision, options };
  return searchSchedule(() => {}, change);
}
const command = (revision: string, action: SearchScheduleAction) => searchSchedule(() => {}, { revision, action });
const persisted = () => db.prepare("SELECT * FROM search_schedule WHERE id=1").get();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "hearalong-schedule-"));
  const filename = join(root, "requests.sqlite");
  vi.stubEnv("HEARALONG_COMPANION_SEARCH_REQUEST_DB", filename);
  vi.stubEnv("HEARALONG_UI_COMPANION_SEARCH", "1");
  vi.stubEnv("HEARALONG_COMPANION_SEARCH", "1");
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", undefined);
  db = new DatabaseSync(filename);
  db.exec(`CREATE TABLE search_meta(key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    CREATE TABLE search_bindings(kind TEXT PRIMARY KEY, pin TEXT NOT NULL);
    CREATE TABLE search_schedule(id INTEGER PRIMARY KEY, revision TEXT NOT NULL, options TEXT NOT NULL,
      pins TEXT NOT NULL, paused INTEGER NOT NULL, requested INTEGER NOT NULL);
    CREATE TABLE schedule_report(id INTEGER PRIMARY KEY, revision TEXT NOT NULL, report TEXT NOT NULL);`);
  db.prepare("INSERT INTO search_meta VALUES ('heartbeat', ?)").run(now());
  db.prepare("INSERT INTO search_bindings VALUES ('movie', ?), ('episode', ?)").run(moviePin, "b".repeat(64));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  db.close();
  await rm(root, { recursive: true, force: true });
});

const candidate = { identity: "tmdb:42", label: "Fixture movie" };
function publish(revision: string, changes = {} as Record<string, unknown>) {
  const report = {
    checkedAt: now(),
    nextRun: null,
    lastRun: null,
    eligible: 1,
    cooldown: 0,
    used: 0,
    downloads: null,
    pendingImports: 0,
    submitted: 0,
    skipped: 0,
    running: false,
    reason: "waiting",
    preview: [{ ...candidate, private: "hidden" }],
    internal: "hidden",
    ...changes,
  };
  db.prepare("INSERT OR REPLACE INTO schedule_report VALUES (1, ?, ?)").run(revision, JSON.stringify(report));
}

it("exposes a bounded disabled preview without leaking bindings or extra worker fields", async () => {
  publish("", { reason: "off" });
  const page = await read();
  expect(page).toMatchObject({
    revision: "",
    paused: false,
    requested: false,
    available: true,
    pairs: { radarr: true, sonarr: true },
    requiresApproval: false,
    options: defaultSearchSchedule,
  });
  expect(page.report?.reason).toBe(searchScheduleReasons.off);
  expect(page.report?.preview).toEqual([candidate]);
  expect(JSON.stringify(page)).not.toContain("hidden");
  expect(JSON.stringify(page)).not.toContain(moviePin);
  await expect(command("", "run")).rejects.toThrow(/Enable/);
  expect(persisted()).toBeUndefined();
});

it("rejects unexpected commands, hidden options, incorrect types and unsafe bounds", () => {
  const invalid = [
    { radarr: false },
    { enabled: 1 },
    { intervalHours: 0 },
    { intervalHours: 169 },
    { endHour: 24 },
    { startHour: -1 },
    { moviesPerRun: 51 },
    { episodesPerRun: 0 },
    { dailyLimit: 501 },
    { maxDownloads: 21 },
    { retryDays: 0 },
    { maxAttempts: 11 },
    { minFreeGB: 100001 },
    { dailyLimit: 1.1 },
    { pins: {} },
  ];
  for (const patch of invalid) {
    expect(() =>
      parseScheduleChange({ revision: "", approval: moviePin, options: { ...movies, ...patch } }, "PUT"),
    ).toThrow(ScheduleInputError);
  }
  for (const body of [null, {}, { revision: "", action: "force" }, { revision: "", action: "run", options: movies }]) {
    expect(() => parseScheduleChange(body, "POST")).toThrow(ScheduleInputError);
  }
  const options = { ...movies, startHour: 23, endHour: 1, dailyLimit: 500, minFreeGB: 100000 };
  expect(() => parseScheduleChange({ revision: "", options }, "PUT")).toThrow(ScheduleInputError);
  const change = { revision: "", options, approval: moviePin };
  expect(parseScheduleChange(change, "PUT")).toEqual(change);
  const disable = { revision: "", options: defaultSearchSchedule };
  expect(parseScheduleChange(disable, "PUT")).toEqual(disable);
});

it("checks the current session before committing and rejects a second writer with the same revision", async () => {
  const change = { revision: "", options: movies, approval: (await read()).approval };
  await expect(
    searchSchedule(() => {
      throw new Error("Expired");
    }, change),
  ).rejects.toThrow("Expired");
  expect(persisted()).toBeUndefined();
  const attempts = await Promise.allSettled([save(), save()]);
  expect(attempts.filter(row => row.status === "fulfilled")).toHaveLength(1);
  expect(attempts.find(row => row.status === "rejected")?.reason).toBeInstanceOf(ScheduleConflict);
  expect(persisted()).toMatchObject({ pins: JSON.stringify({ movie: moviePin }), requested: 0, paused: 0 });
  const current = await read();
  expect(current.revision).not.toBe("");
  expect(current.options).toEqual(movies);
});

it("rejects a connection replacement between reading the page and confirming activation", async () => {
  const { revision, approval } = await read();
  db.prepare("UPDATE search_bindings SET pin=? WHERE kind='movie'").run("d".repeat(64));
  await expect(searchSchedule(() => {}, { revision, approval, options: movies })).rejects.toThrow(/changed/);
  expect(persisted()).toBeUndefined();
  expect((await read()).approval).not.toBe(approval);
});

it("requires a deliberate re-save before a changed pair can run or resume, even across a pause", async () => {
  const saved = await save();
  publish(saved.revision);
  db.exec("DELETE FROM search_bindings WHERE kind='episode'");
  expect((await read()).requiresApproval).toBe(false);
  await expect(save(saved.revision, { ...movies, sonarr: true })).rejects.toThrow(/Sonarr/);
  const replacement = "c".repeat(64);
  db.prepare("UPDATE search_bindings SET pin=? WHERE kind='movie'").run(replacement);
  expect(await read()).toMatchObject({ requiresApproval: true, report: null });
  await expect(command(saved.revision, "run")).rejects.toThrow(/changed/);
  const paused = await command(saved.revision, "pause");
  expect(persisted()?.pins).toBe(JSON.stringify({ movie: moviePin }));
  await expect(command(paused.revision, "resume")).rejects.toThrow(/changed/);
  const approved = await save(paused.revision);
  expect(approved).toMatchObject({ paused: true, requiresApproval: false });
  expect(persisted()?.pins).toBe(JSON.stringify({ movie: replacement }));
  await expect(command(approved.revision, "run")).rejects.toThrow(/Resume/);
  db.exec("DELETE FROM search_bindings");
  await expect(command(approved.revision, "resume")).rejects.toThrow(/Radarr/);
  db.prepare("INSERT INTO search_bindings VALUES ('movie', ?)").run(replacement);
  expect((await command(approved.revision, "resume")).paused).toBe(false);
});

it("rejects missing, stale or malformed worker reports and double runs without submitting a search directly", async () => {
  const { revision } = await save();
  publish("");
  expect((await read()).report).toBeNull();
  db.prepare("UPDATE schedule_report SET revision=?, report='not json'").run(revision);
  expect((await read()).report).toBeNull();
  const invalid = [
    { checkedAt: now() - 121 },
    { checkedAt: now() + 90 },
    { reason: "__proto__" },
    { pendingImports: 10001 },
    { used: -1 },
    { preview: Array(21).fill(candidate) },
    { preview: [{ identity: "tmdb:0", label: "invalid" }] },
    { preview: [{ ...candidate, label: "x".repeat(241) }] },
  ];
  for (const patch of invalid) {
    publish(revision, patch);
    expect((await read()).report).toBeNull();
    await expect(command(revision, "run")).rejects.toThrow(/preview/);
  }
  publish(revision, { running: true });
  await expect(command(revision, "run")).rejects.toThrow(/progress/);
  publish(revision);
  const pending = await command(revision, "run");
  expect(pending).toMatchObject({ requested: true, paused: false, report: null });
  expect(persisted()?.requested).toBeGreaterThan(0);
  await expect(command(pending.revision, "run")).rejects.toThrow(/pending/);
  await expect(command(revision, "run")).rejects.toThrow(/Refresh/);
  expect((await command(pending.revision, "pause")).requested).toBe(false);
  expect(persisted()?.requested).toBe(0);
});

it("permits stopping but not starting while the controller or plugin is unavailable", async () => {
  const { revision } = await save("", { ...movies, sonarr: true });
  expect(JSON.parse(String(persisted()?.pins))).toEqual({ movie: moviePin, episode: "b".repeat(64) });
  publish(revision);
  db.exec("UPDATE search_meta SET value=0");
  expect((await read()).available).toBe(false);
  await expect(command(revision, "run")).rejects.toThrow(ScheduleConflict);
  const paused = await command(revision, "pause");
  db.prepare("UPDATE search_meta SET value=?").run(now());
  vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", join(root, "unavailable.json"));
  expect((await read()).available).toBe(false);
  await expect(command(paused.revision, "resume")).rejects.toThrow(ScheduleConflict);
  await expect(save(paused.revision)).rejects.toThrow(ScheduleConflict);
  const disabled = await save(paused.revision, defaultSearchSchedule);
  expect(disabled).toMatchObject({ paused: false, requested: false, options: defaultSearchSchedule });
  expect(persisted()?.pins).toBe("{}");
});

it("does not initialize missing controller tables or bypass either deployment switch", async () => {
  let revision = "";
  for (const key of ["HEARALONG_UI_COMPANION_SEARCH", "HEARALONG_COMPANION_SEARCH"]) {
    const current = await save(revision);
    publish(current.revision);
    vi.stubEnv(key, "0");
    expect(await read()).toMatchObject({ available: false, options: movies, report: null });
    await expect(command(current.revision, "run")).rejects.toThrow(ScheduleConflict);
    const paused = await command(current.revision, "pause");
    const stopped = await save(paused.revision, defaultSearchSchedule);
    expect(stopped.options.enabled).toBe(false);
    revision = stopped.revision;
    await expect(save(revision)).rejects.toThrow(ScheduleConflict);
    vi.stubEnv(key, "1");
  }
  db.exec("DROP TABLE search_schedule");
  expect((await read()).available).toBe(false);
  await expect(save()).rejects.toThrow(ScheduleConflict);
  expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name='search_schedule'").get()).toBeUndefined();
});

it("requires same-origin admin access, audits revisions and fails safely on corrupted storage", async () => {
  const accounts = new AccountStore(":memory:");
  const store = new SetupStore(join(root, "setup"));
  const auth = new SetupAuth(store, accounts);
  const app = Fastify();
  registerSecurityAudit(app, auth);
  registerAccessPolicy(app, auth, () => true);
  registerSetupRoutes(app, store, auth);
  try {
    const admin = accounts.create(
      "Fixture admin",
      "admin",
      { embyUserId: null, embyDeviceId: null },
      { hash: "fixture", salt: "fixture" },
    );
    const headers = { cookie: "hearalong_owner=" + accounts.issueSession(admin.id, Date.now() + 60_000) };
    const url = "/api/setup/search-schedule";
    expect((await app.inject(url)).statusCode).toBe(401);
    const view = await app.inject({ url, headers });
    expect(view.headers["cache-control"]).toContain("no-store");
    const put = {
      url,
      method: "PUT" as const,
      headers,
      payload: { revision: "", options: movies, approval: view.json().approval },
    };
    expect((await app.inject({ ...put, headers: { ...headers, origin: "https://other.test" } })).statusCode).toBe(403);
    expect((await app.inject({ ...put, payload: { revision: "", options: {} } })).statusCode).toBe(400);
    const saved = await app.inject(put);
    expect(saved.statusCode).toBe(200);
    const pause = {
      url,
      headers,
      method: "POST" as const,
      payload: { revision: saved.json().revision, action: "pause" },
    };
    const paused = await app.inject(pause);
    expect(paused.statusCode).toBe(200);
    expect((await app.inject(pause)).statusCode).toBe(409);
    expect(accounts.recentSecurityEvents().slice(0, 3)).toMatchObject([
      { actor: admin.id, action: "pause-search-schedule", status: 409, revision: null },
      { actor: admin.id, action: "pause-search-schedule", status: 200, revision: paused.json().revision },
      { actor: admin.id, action: "change-search-schedule", status: 200, revision: saved.json().revision },
    ]);
    db.exec("UPDATE search_schedule SET options='private invalid storage'");
    const broken = await app.inject({ url, headers });
    expect(broken.statusCode).toBe(503);
    expect(broken.body).not.toContain("private invalid storage");
  } finally {
    await app.close();
    accounts.close();
  }
});
