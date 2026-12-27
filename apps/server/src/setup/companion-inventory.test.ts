import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it, vi } from "vitest";
import { readInventoryPage, saveInventoryOptions } from "./companion-inventory.js";

it("defaults off, saves only two booleans and reads findings with deterministic paging", async () => {
  const root = await mkdtemp(join(tmpdir(), "hearalong-inventory-"));
  const dbPath = join(root, "inventory.sqlite");
  vi.stubEnv("HEARALONG_INVENTORY_POLICY_FILE", join(root, "policy.json"));
  vi.stubEnv("HEARALONG_INVENTORY_DB", dbPath);
  vi.stubEnv("HEARALONG_COMPANION_MONITOR", "0");
  vi.stubEnv("HEARALONG_COMPANION_BACKFILL", "0");
  try {
    expect(await readInventoryPage("backfill", "")).toMatchObject({
      configured: true,
      available: false,
      options: { ongoing: false, backfill: false },
    });
    await expect(saveInventoryOptions({ ongoing: true, backfill: false, search: true }, () => {})).rejects.toThrow();
    const guard = vi.fn();
    await saveInventoryOptions({ ongoing: true, backfill: false }, guard);
    expect(guard).toHaveBeenCalled();
    const db = new DatabaseSync(dbPath);
    try {
      db.exec("CREATE TABLE inventory (identity TEXT PRIMARY KEY, state TEXT, ongoing INTEGER, backfill INTEGER)");
      const insert = db.prepare("INSERT INTO inventory VALUES (?, 'missing', 1, 0)");
      for (let index = 100; index < 130; index++) insert.run(`tmdb:${index}`);
      db.exec("INSERT INTO inventory VALUES ('tmdb:130','imported',1,1)");
      db.exec(`CREATE TABLE inventory_progress(kind,state,checked,total,held,example,last_good,pin);
        INSERT INTO inventory_progress VALUES('movie','invalid-path',10,10,1,'tmdb:42',12345,'private'),
          ('series','rate-limited',8,1000,0,'/private/path',NULL,'private')`);
    } finally {
      db.close();
    }
    const page = await readInventoryPage("ongoing", "");
    expect(await readInventoryPage(undefined, "")).toEqual(page);
    expect(page.mode).toBe("ongoing");
    expect(page.scans).toEqual([
      { kind: "movie", state: "invalid-path", checked: 10, total: 10, held: 1, example: "tmdb:42", lastGood: 12345 },
      { kind: "series", state: "rate-limited", checked: 8, total: 1000, held: 0, example: "", lastGood: null },
    ]);
    expect(page.options).toEqual({ ongoing: true, backfill: false });
    expect(page.findings).toHaveLength(25);
    expect(page.next).toBe("tmdb:124");
    expect((await readInventoryPage("ongoing", page.next!)).findings).toHaveLength(5);
    expect((await readInventoryPage("backfill", "")).findings).toHaveLength(0);
    await expect(readInventoryPage("backfill", "../../invalid")).rejects.toThrow();
  } finally {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
