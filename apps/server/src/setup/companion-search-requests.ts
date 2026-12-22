import { lstat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import type { CompanionSearchPhase, CompanionSearchStatus } from "@hearalong/shared";
import { pluginActionError } from "./plugin-policy.js";

const phases = new Set([
  "queued",
  "dispatching",
  "waiting-import",
  "delivery-unknown",
  "unsent",
  "preparing",
  "ready",
  "previously-ready",
  "review",
  "no-match",
]);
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

export function searchEnabled() {
  return process.env.HEARALONG_UI_COMPANION_SEARCH === "1" && process.env.HEARALONG_COMPANION_SEARCH === "1";
}

export function searchRequestDatabase(readOnly = true) {
  return database(process.env.HEARALONG_COMPANION_SEARCH_REQUEST_DB, readOnly);
}

function queueDatabase(readOnly = true) {
  return searchEnabled() ? searchRequestDatabase(readOnly) : undefined;
}

export function controllerReady(db: DatabaseSync, now: number) {
  const heartbeat = db.prepare("SELECT value FROM search_meta WHERE key = 'heartbeat'").get()?.value;
  return (
    typeof heartbeat === "number" && Number.isSafeInteger(heartbeat) && heartbeat <= now + 30 && heartbeat >= now - 120
  );
}

export function validSearchPin(pin: unknown): pin is string {
  return typeof pin === "string" && pin.length === 64 && /^[a-f0-9]{64}$/.test(pin);
}

export function searchBinding(db: DatabaseSync, kind: "movie" | "episode"): string | undefined {
  const pin = db.prepare("SELECT pin FROM search_bindings WHERE kind = ?").get(kind)?.pin;
  return validSearchPin(pin) ? pin : undefined;
}

function capacity(db: DatabaseSync, now: number) {
  const pending = db.prepare("SELECT 1 FROM search_requests WHERE phase IN ('queued','dispatching') LIMIT 1").get();
  if (pending) return "busy";
  const full = db
    .prepare(
      "SELECT 1 FROM search_requests WHERE phase IN ('waiting-import','delivery-unknown') AND created>=? LIMIT 1 OFFSET 3",
    )
    .get(now - 86400);
  return full ? "imports" : undefined;
}

export async function companionSearchStatus(visible: string[] = []): Promise<CompanionSearchStatus> {
  if (visible.length > 25 || !visible.every(validSearchIdentity)) throw new Error("Invalid inventory page.");
  const db = await queueDatabase();
  if (!db) return { ...disabled, reason: searchEnabled() ? "storage" : "disabled" };
  try {
    const now = nowSeconds();
    const unavailable = (await pluginActionError("arr")) ? "plugin" : !controllerReady(db, now) ? "offline" : undefined;
    const reason = unavailable ?? capacity(db, now);
    // A visible title's older request must not fall off the recent-history limit.
    const requests = db
      .prepare(
        `WITH recent AS (
      SELECT identity FROM search_requests
      ORDER BY (phase IN ('queued','dispatching','waiting-import','delivery-unknown','preparing')) DESC, created DESC, rowid DESC LIMIT 30)
      SELECT identity, phase, updated, binding_pin,
        (SELECT pin FROM search_bindings WHERE kind = CASE WHEN identity GLOB 'tmdb:*' THEN 'movie' ELSE 'episode' END) AS current_pin
      FROM search_requests
      WHERE identity IN (SELECT identity FROM recent UNION SELECT value FROM json_each(?))
      ORDER BY (phase IN ('queued','dispatching','waiting-import','delivery-unknown','preparing')) DESC, created DESC, rowid DESC`,
      )
      .all(JSON.stringify(visible))
      .flatMap(row => {
        if (!validSearchIdentity(row.identity) || typeof row.phase !== "string" || !phases.has(row.phase)) return [];
        const stale =
          unavailable ||
          !validSearchPin(row.current_pin) ||
          row.binding_pin !== row.current_pin ||
          typeof row.updated !== "number" ||
          row.updated < now - 120 ||
          row.updated > now + 30;
        const phase: CompanionSearchPhase =
          row.phase === "ready" && (stale || visible.includes(row.identity))
            ? "previously-ready"
            : (row.phase as CompanionSearchPhase);
        return [{ identity: row.identity, phase }];
      });
    return { enabled: !unavailable, accepting: !reason, ...(reason ? { reason } : {}), requests };
  } finally {
    db.close();
  }
}

async function checkMissing(identity: string) {
  const db = await database(process.env.HEARALONG_INVENTORY_DB);
  if (!db) return false;
  try {
    return Boolean(
      db
        .prepare("SELECT 1 FROM inventory WHERE identity = ? AND state = 'missing' AND (ongoing = 1 OR backfill = 1)")
        .get(identity),
    );
  } finally {
    db.close();
  }
}

export async function requestCompanionSearch(input: unknown, guard: () => void): Promise<void> {
  if (
    !input ||
    typeof input !== "object" ||
    Object.keys(input).length !== 2 ||
    !("identity" in input) ||
    !validSearchIdentity(input.identity) ||
    !("confirmed" in input) ||
    input.confirmed !== true
  ) {
    throw new Error("Confirm a search for one movie or one episode.");
  }
  const identity = input.identity;
  if (!(await checkMissing(identity)))
    throw new CompanionSearchUnavailable(
      "This title is no longer listed as an eligible missing companion. Refresh inventory.",
    );
  const db = await queueDatabase(false);
  if (!db)
    throw new CompanionSearchUnavailable(
      searchEnabled()
        ? "The request database is unavailable. Check the Arr controller’s shared storage."
        : "Manual search requests are disabled. Ask the host operator to enable companion searches.",
    );
  try {
    db.exec("BEGIN IMMEDIATE");
    const now = nowSeconds();
    if (!controllerReady(db, now))
      throw new CompanionSearchUnavailable(
        "The Arr controller is unavailable. Check that it is running, then refresh findings.",
      );
    const block = capacity(db, now);
    if (block)
      throw new CompanionSearchUnavailable(
        block === "busy"
          ? "Another search is being sent. Check Search requests before confirming this one."
          : "Four recent searches are waiting for import. Check the companion app’s Activity queue before trying again.",
      );
    const previous = db.prepare("SELECT phase FROM search_requests WHERE identity = ?").get(identity);
    if (previous && previous.phase !== "unsent") {
      throw new CompanionSearchUnavailable(
        "This title already has a request. Check its status; it will not be submitted again.",
      );
    }
    const kind = identity.startsWith("tmdb:") ? "movie" : "episode";
    const pin = searchBinding(db, kind);
    if (!pin) throw new CompanionSearchUnavailable("This Arr pair is no longer configured. Refresh inventory.");
    guard();
    db.prepare(
      `INSERT INTO search_requests (identity, phase, created, updated, binding_pin) VALUES (?, 'queued', ?, ?, ?)
      ON CONFLICT(identity) DO UPDATE SET phase='queued', created=excluded.created, updated=excluded.updated,
        binding_pin=excluded.binding_pin WHERE phase='unsent'`,
    ).run(identity, now, now, pin);
    db.exec("COMMIT");
  } finally {
    db.close();
  } // Closing rolls back any uncommitted transaction.
}
