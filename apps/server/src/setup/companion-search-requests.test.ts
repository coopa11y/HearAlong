import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { companionSearchStatus, requestCompanionSearch, validSearchIdentity } from "./companion-search-requests.js";

it("accepts only canonical single-title identifiers", () => {
  for (const value of ["tmdb:42", "tvdb:42:0:4"]) expect(validSearchIdentity(value)).toBe(true);
  for (const value of ["tmdb:0", "tmdb:2147483648", "tmdb:042", "tvdb:42:4", "tvdb:42:0:0", "tvdb:42:0:4:5"]) {
    expect(validSearchIdentity(value)).toBe(false);
  }
});

it("requires opt-in, live controller, explicit confirmation, and current missing inventory", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "hearalong-ui-search-"));
  const requestDb = path.join(root, "requests.sqlite");
  const inventory = path.join(root, "inventory.sqlite");
  const db = new DatabaseSync(requestDb);
  const source = new DatabaseSync(inventory);
  try {
    db.exec(`CREATE TABLE search_meta (key TEXT PRIMARY KEY, value INTEGER);
      CREATE TABLE search_requests (identity TEXT PRIMARY KEY, phase TEXT, created INTEGER, updated INTEGER, binding_pin TEXT);
      CREATE TABLE search_bindings (kind TEXT PRIMARY KEY, pin TEXT);
      INSERT INTO search_bindings VALUES ('movie', '${"f".repeat(64)}');`);
    source.exec(`CREATE TABLE inventory (identity TEXT PRIMARY KEY, state TEXT, ongoing INTEGER, backfill INTEGER);
      INSERT INTO inventory VALUES ('tmdb:42','missing',1,0), ('tmdb:43','missing',0,1), ('tmdb:44','imported',1,0);`);
    vi.stubEnv("HEARALONG_COMPANION_SEARCH_REQUEST_DB", requestDb);
    vi.stubEnv("HEARALONG_INVENTORY_DB", inventory);
    vi.stubEnv("HEARALONG_COMPANION_SEARCH", "1");
    vi.stubEnv("HEARALONG_UI_COMPANION_SEARCH", "0");
    const confirmed = { identity: "tmdb:42", confirmed: true };
    const guard = vi.fn();
    expect(await companionSearchStatus()).toMatchObject({ enabled: false, reason: "disabled" });
    await expect(requestCompanionSearch(confirmed, guard)).rejects.toThrow("disabled");
    vi.stubEnv("HEARALONG_UI_COMPANION_SEARCH", "1");
    expect(await companionSearchStatus()).toMatchObject({ enabled: false, reason: "offline" });
    await expect(requestCompanionSearch(confirmed, guard)).rejects.toThrow("unavailable");
    db.prepare("INSERT INTO search_meta VALUES ('heartbeat',?)").run(Math.floor(Date.now() / 1000));
    await expect(requestCompanionSearch({ identity: "tmdb:42" }, guard)).rejects.toThrow("Confirm");
    await expect(requestCompanionSearch({ identity: "tmdb:44", confirmed: true }, guard)).rejects.toThrow("no longer");
    expect(guard).not.toHaveBeenCalled();
    await expect(
      requestCompanionSearch(confirmed, () => {
        throw new Error("Authorization changed");
      }),
    ).rejects.toThrow("Authorization");
    const pending = await Promise.allSettled([
      requestCompanionSearch(confirmed, guard),
      requestCompanionSearch({ identity: "tmdb:43", confirmed: true }, guard),
    ]);
    expect(pending.filter(row => row.status === "fulfilled")).toHaveLength(1);
    expect(await companionSearchStatus()).toMatchObject({ enabled: true, accepting: false, reason: "busy" });
    const request = db.prepare("SELECT identity FROM search_requests").get()!;
    db.exec("UPDATE search_requests SET phase='ready'");
    await expect(requestCompanionSearch({ identity: request.identity, confirmed: true }, guard)).rejects.toThrow(
      "already has",
    );
    expect((await companionSearchStatus()).requests).toEqual([{ identity: request.identity, phase: "ready" }]);
    const held = [{ identity: request.identity, phase: "previously-ready" }];
    expect((await companionSearchStatus([String(request.identity)])).requests).toEqual(held);
    db.exec("UPDATE search_requests SET updated=unixepoch()-180");
    expect((await companionSearchStatus()).requests).toEqual(held);
    db.exec(`UPDATE search_requests SET updated=unixepoch(); UPDATE search_bindings SET pin='${"a".repeat(64)}'`);
    expect((await companionSearchStatus()).requests).toEqual(held);
    await expect(requestCompanionSearch({ identity: request.identity, confirmed: true }, guard)).rejects.toThrow(
      "already has",
    );
    db.exec(`UPDATE search_bindings SET pin='${"f".repeat(64)}'`);
    db.exec("UPDATE search_requests SET phase='review'");
    await expect(requestCompanionSearch({ identity: request.identity, confirmed: true }, guard)).rejects.toThrow(
      "already has",
    );
    db.exec("UPDATE search_requests SET phase='unsent'");
    await expect(requestCompanionSearch({ identity: request.identity }, guard)).rejects.toThrow("Confirm");
    await requestCompanionSearch({ identity: request.identity, confirmed: true }, guard);
    expect((await companionSearchStatus()).requests).toEqual([{ identity: request.identity, phase: "queued" }]);
    db.exec("UPDATE search_requests SET phase='review'");
    for (let i = 100; i < 140; i++) {
      db.prepare("INSERT INTO search_requests (identity,phase,created) VALUES (?, 'ready', ?)").run(
        "tmdb:" + i,
        2_000_000_000,
      );
    }
    expect((await companionSearchStatus()).requests).toHaveLength(30);
    const page = await companionSearchStatus([String(request.identity)]);
    expect(page.requests).toHaveLength(31);
    expect(page.requests).toContainEqual({ identity: request.identity, phase: "review" });
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1000 UNION ALL SELECT i+1 FROM n WHERE i<11000)
      INSERT INTO search_requests(identity,phase,created) SELECT 'tmdb:'||i,'ready',1 FROM n`);
    const fresh = request.identity === "tmdb:42" ? "tmdb:43" : "tmdb:42";
    expect((await companionSearchStatus()).accepting).toBe(true);
    await requestCompanionSearch({ identity: fresh, confirmed: true }, guard);
    expect((await companionSearchStatus([String(request.identity)])).requests).toContainEqual({
      identity: request.identity,
      phase: "review",
    });
    expect(db.prepare("SELECT count(*) AS total FROM search_requests").get()?.total).toBe(10043);
    db.exec(
      "UPDATE search_requests SET phase='waiting-import', created=unixepoch() WHERE identity IN ('tmdb:42','tmdb:43','tmdb:101','tmdb:102')",
    );
    expect(await companionSearchStatus()).toMatchObject({ enabled: true, accepting: false, reason: "imports" });
    await expect(requestCompanionSearch(confirmed, guard)).rejects.toThrow("Four recent searches");
    await expect(companionSearchStatus(Array(26).fill("tmdb:42"))).rejects.toThrow("Invalid inventory page");
  } finally {
    db.close();
    source.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
