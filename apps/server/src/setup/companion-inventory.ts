import { lstat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import type { InventoryMode, InventoryOptions, InventoryPage } from "@hearalong/shared";
import { atomicWrite } from "./state-files.js";
import { readRegularJson } from "./preparation-control.js";

export function parseInventoryOptions(input: unknown): InventoryOptions {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 2 ||
      !("ongoing" in input) || typeof input.ongoing !== "boolean" ||
      !("backfill" in input) || typeof input.backfill !== "boolean") {
    throw new Error("Choose whether to enable ongoing monitoring and backfill.");
  }
  return { ongoing: input.ongoing, backfill: input.backfill };
}

async function inventoryOptions(filename?: string): Promise<InventoryOptions> {
  if (!filename) return { ongoing: false, backfill: false };
  try {
    const policy = await readRegularJson<{ version: unknown; options: unknown }>(filename, 4096);
    if (policy.version !== 1) throw new Error("Unsupported inventory policy.");
    return parseInventoryOptions(policy.options);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return {
      ongoing: process.env.HEARALONG_COMPANION_MONITOR === "1",
      backfill: process.env.HEARALONG_COMPANION_BACKFILL === "1",
    };
  }
}

export async function saveInventoryOptions(input: unknown, guard: () => void): Promise<InventoryOptions> {
  const filename = process.env.HEARALONG_INVENTORY_POLICY_FILE;
  if (!filename) throw new Error("Inventory settings require the shared controller policy mount.");
  const options = parseInventoryOptions(input);
  await atomicWrite(filename, { version: 1, options }, 0o640, guard);
  return options;
}

export async function readInventoryPage(mode: InventoryMode, after: string): Promise<InventoryPage> {
  if (mode !== "ongoing" && mode !== "backfill") throw new Error("Choose a valid inventory view.");
  if (typeof after !== "string" || (after && !/^(?:tmdb:[0-9]{1,10}|tvdb:[0-9]{1,10}:[0-9]{1,3}:[0-9]{1,4})$/.test(after))) {
    throw new Error("Invalid inventory page cursor.");
  }
  const filename = process.env.HEARALONG_INVENTORY_POLICY_FILE;
  const database = process.env.HEARALONG_INVENTORY_DB;
  const options = await inventoryOptions(filename);
  const empty: InventoryPage = { configured: Boolean(filename && database), available: false, options, findings: [], next: null };
  if (!database || !(await lstat(database).catch(error => {
    if (error.code === "ENOENT") return null;
    throw error;
  }))?.isFile()) return empty;
  const db = new DatabaseSync(database, { readOnly: true });
  try {
    db.exec("PRAGMA trusted_schema = OFF");
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='inventory'").get()) return empty;
    const pageSize = 25;
    const hasLabels = db.prepare("PRAGMA table_info(inventory)").all().some(column => column.name === "label");
    const labelColumn = hasLabels ? ", label" : "";
    const rows = db.prepare(`SELECT identity, state${labelColumn} FROM inventory WHERE ${mode}=1 AND identity > ?
      AND state NOT IN ('imported', 'ineligible') ORDER BY identity LIMIT ?`).all(after, pageSize + 1);
    const findings = rows.slice(0, pageSize).map(row => ({
      identity: String(row.identity), state: String(row.state),
      ...(typeof row.label === "string" && row.label ? { label: row.label.slice(0, 240) } : {}),
    }));
    return { ...empty, available: true, findings, next: rows.length > pageSize ? findings.at(-1)!.identity : null };
  } finally { db.close(); }
}
