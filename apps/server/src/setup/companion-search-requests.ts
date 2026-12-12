import { lstat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import type { CompanionSearchPhase, CompanionSearchStatus } from "@hearalong/shared";
import { pluginActionError } from "./plugin-policy.js";

const phases = new Set(["queued", "dispatching", "waiting-import", "preparing", "ready", "review"]);
const nowSeconds = () => Math.floor(Date.now() / 1000);
const disabled: CompanionSearchStatus = { enabled: false, accepting: false, requests: [] };
export class CompanionSearchUnavailable extends Error {}

export function validSearchIdentity(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const m = /^(?:tmdb:([1-9][0-9]{0,9})|tvdb:([1-9][0-9]{0,9}):(0|[1-9][0-9]{0,2}):([1-9][0-9]{0,3}))$/.exec(value);
  return Boolean(m && m[0] === value && Number(m[1] ?? m[2]) <= 2147483647);
}

async function database(filename: string | undefined, readOnly = true) {
  if (!filename || !(await lstat(filename).catch(() => null))?.isFile()) return undefined;
  const db = new DatabaseSync(filename, { readOnly, timeout: 1000 });
  db.exec("PRAGMA trusted_schema = OFF");
  return db;
}

async function queueDatabase(readOnly = true) {
  if (process.env.HEARALONG_UI_COMPANION_SEARCH !== "1" || process.env.HEARALONG_COMPANION_SEARCH !== "1") return undefined;
  return database(process.env.HEARALONG_COMPANION_SEARCH_REQUEST_DB, readOnly);
}

function controllerReady(db: DatabaseSync, now: number) {
  const heartbeat = db.prepare("SELECT value FROM search_meta WHERE key = 'heartbeat'").get()?.value;
  return typeof heartbeat === "number" && heartbeat <= now + 30 && heartbeat >= now - 120;
}

function pendingRequest(db: DatabaseSync, now: number) {
  const pending = db.prepare("SELECT 1 FROM search_requests WHERE phase IN ('queued','dispatching') LIMIT 1").get();
  const waiting = db.prepare("SELECT count(*) AS total FROM search_requests WHERE phase='waiting-import' AND created>=?").get(now - 86400);
  return Boolean(pending) || Number(waiting?.total) >= 4;
}

export async function companionSearchStatus(): Promise<CompanionSearchStatus> {
  const db = await queueDatabase();
  if (!db) return disabled;
  try {
    const now = nowSeconds();
    const enabled = !await pluginActionError("arr") && controllerReady(db, now);
    const requests = db.prepare(`SELECT identity, phase FROM search_requests
      ORDER BY (phase IN ('queued','dispatching','waiting-import','preparing')) DESC, created DESC, rowid DESC LIMIT 30`)
      .all().flatMap(row => validSearchIdentity(row.identity) && typeof row.phase === "string" && phases.has(row.phase)
        ? [{ identity: row.identity, phase: row.phase as CompanionSearchPhase }] : []);
    return { enabled, accepting: enabled && !pendingRequest(db, now), requests };
  } finally { db.close(); }
}

async function checkMissing(identity: string) {
  const db = await database(process.env.HEARALONG_INVENTORY_DB);
  if (!db) return false;
  try {
    return Boolean(db.prepare("SELECT 1 FROM inventory WHERE identity = ? AND state = 'missing' AND (ongoing = 1 OR backfill = 1)").get(identity));
  } finally { db.close(); }
}

export async function requestCompanionSearch(input: unknown, guard: () => void): Promise<void> {
  if (!input || typeof input !== "object" || Object.keys(input).length !== 2 || !("identity" in input)
    || !validSearchIdentity(input.identity) || !("confirmed" in input) || input.confirmed !== true) {
    throw new Error("Confirm a search for one movie or one episode.");
  }
  const identity = input.identity;
  if (!await checkMissing(identity)) throw new CompanionSearchUnavailable("This title is no longer listed as an eligible missing companion. Refresh inventory.");
  const db = await queueDatabase(false);
  if (!db) throw new CompanionSearchUnavailable("Companion search requests are disabled or the controller is unavailable.");
  try {
    db.exec("BEGIN IMMEDIATE");
    const now = nowSeconds();
    if (!controllerReady(db, now) || pendingRequest(db, now)) throw new CompanionSearchUnavailable("The controller is unavailable or the request limit has been reached. Check search status.");
    if (db.prepare("SELECT 1 FROM search_requests WHERE identity = ?").get(identity)) {
      throw new CompanionSearchUnavailable("This title already has a request. Check its status; it will not be submitted again.");
    }
    const kind = identity.startsWith("tmdb:") ? "movie" : "episode";
    const pin = db.prepare("SELECT pin FROM search_bindings WHERE kind = ?").get(kind)?.pin;
    if (typeof pin !== "string" || !/^[a-f0-9]{64}$/.test(pin)) throw new CompanionSearchUnavailable("This Arr pair is no longer configured. Refresh inventory.");
    if (Number(db.prepare("SELECT count(*) AS total FROM search_requests").get()?.total) >= 10000) {
      throw new CompanionSearchUnavailable("Search request history has reached its safety limit.");
    }
    guard();
    db.prepare("INSERT INTO search_requests (identity, phase, created, updated, binding_pin) VALUES (?, 'queued', ?, ?, ?)").run(identity, now, now, pin);
    db.exec("COMMIT");
  } finally { db.close(); } // Closing rolls back any uncommitted transaction.
}
