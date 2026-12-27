import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { defaultSearchSchedule, type SearchScheduleOptions, type SearchSchedulePage } from "@hearalong/shared";
import { validMediaServerKey } from "../media-server-scope.js";
import {
  controllerReady,
  searchBinding,
  searchEnabled,
  searchRequestDatabase,
  validSearchPin,
} from "./companion-search-requests.js";
import { pluginActionError } from "./plugin-policy.js";
import { publicScheduleReport, validScheduleOptions, type ScheduleChange } from "./search-schedule-validation.js";

export class ScheduleConflict extends Error {}
type Pins = Partial<Record<"movie" | "episode", string>>;
type SavedSchedule = Pick<SearchSchedulePage, "revision" | "options" | "paused"> & { requested: number; pins: Pins };
const initial = (): SavedSchedule => ({
  revision: "",
  options: { ...defaultSearchSchedule },
  paused: false,
  requested: 0,
  pins: {},
});
const unavailable = "Scheduled searches need a connected Arr controller and the search request settings in Compose.";
const changed = "Arr connections changed. Check the selected pairs and save Scheduled searches again.";

function checkPins(pins: unknown, options: SearchScheduleOptions): pins is Pins {
  if (!pins || typeof pins !== "object" || Array.isArray(pins)) return false;
  const expected = options.enabled ? Number(options.radarr) + Number(options.sonarr) : 0;
  return (
    Object.keys(pins).length === expected &&
    Object.entries(pins).every(
      ([kind, pin]) =>
        ((kind === "movie" && options.radarr) || (kind === "episode" && options.sonarr)) && validSearchPin(pin),
    )
  );
}

function currentSchedule(db: DatabaseSync): SavedSchedule {
  const row = db
    .prepare(
      `SELECT revision, paused, requested,
    CASE WHEN length(options)<=2048 THEN options END AS options,
    CASE WHEN length(pins)<=512 THEN pins END AS pins
    FROM search_schedule WHERE id=1`,
    )
    .get();
  if (!row) return initial();
  const options: unknown = typeof row.options === "string" ? JSON.parse(row.options) : null;
  const pins: unknown = typeof row.pins === "string" ? JSON.parse(row.pins) : null;
  if (
    typeof row.revision !== "string" ||
    !validMediaServerKey(row.revision) ||
    !validScheduleOptions(options) ||
    !checkPins(pins, options) ||
    (row.paused !== 0 && row.paused !== 1) ||
    typeof row.requested !== "number" ||
    !Number.isSafeInteger(row.requested) ||
    row.requested < 0
  ) {
    throw new Error("The saved search schedule is invalid.");
  }
  return { revision: row.revision, options, pins, paused: row.paused === 1, requested: row.requested };
}

function bindings(db: DatabaseSync): Pins {
  const movie = searchBinding(db, "movie");
  const episode = searchBinding(db, "episode");
  return { ...(movie && { movie }), ...(episode && { episode }) };
}

function approvalChanged(saved: Pins, current: Pins) {
  return Boolean(
    (saved.movie && current.movie && saved.movie !== current.movie) ||
    (saved.episode && current.episode && saved.episode !== current.episode),
  );
}

function selectedPins(options: SearchScheduleOptions, pins: Pins): Pins {
  if (!options.enabled) return {};
  const selected: Pins = {};
  if (options.radarr) {
    if (!pins.movie) throw new ScheduleConflict("Check both Radarr connections before enabling movie searches.");
    selected.movie = pins.movie;
  }
  if (options.sonarr) {
    if (!pins.episode) throw new ScheduleConflict("Check both Sonarr connections before enabling episode searches.");
    selected.episode = pins.episode;
  }
  return selected;
}

function status(
  saved: SavedSchedule,
  available: boolean,
  pins: Pins,
  report: SearchSchedulePage["report"],
): SearchSchedulePage {
  const requiresApproval = approvalChanged(saved.pins, pins);
  const pairs = { radarr: Boolean(pins.movie), sonarr: Boolean(pins.episode) };
  // A connection can change while the confirmation dialog is open, without
  // changing the saved schedule revision. Bind approval to that snapshot too.
  const approval = createHash("sha256")
    .update(JSON.stringify([saved.revision, pins.movie, pins.episode]))
    .digest("hex");
  return {
    available,
    pairs,
    approval,
    requiresApproval,
    revision: saved.revision,
    options: saved.options,
    paused: saved.paused,
    requested: saved.requested !== 0,
    report: available && !requiresApproval ? report : null,
  };
}

function ensureAction(change: ScheduleChange, page: SearchSchedulePage) {
  if (!("action" in change)) return;
  const { action } = change;
  if (!page.options.enabled) throw new ScheduleConflict("Enable scheduled searches before using this action.");
  if (action === "pause" && page.paused) throw new ScheduleConflict("Scheduled searches are already paused.");
  if (action === "resume" && !page.paused) throw new ScheduleConflict("Scheduled searches are not paused.");
  if (action === "run") {
    if (page.paused) throw new ScheduleConflict("Resume scheduled searches before requesting a run.");
    if (page.requested || page.report?.running)
      throw new ScheduleConflict("A search run is already pending or in progress.");
    if (!page.report) throw new ScheduleConflict("Waiting for a current preview. Refresh the schedule in a minute.");
  }
}

function applyChange(
  change: ScheduleChange,
  current: SavedSchedule,
  page: SearchSchedulePage,
  pins: Pins,
  now: number,
): SavedSchedule {
  if (change.revision !== current.revision)
    throw new ScheduleConflict("The schedule changed. Refresh before trying again.");
  const options = "options" in change ? change.options : current.options;
  const action = "action" in change ? change.action : null;
  if (options.enabled && action !== "pause") {
    if (!page.available) throw new ScheduleConflict(unavailable);
    if ("options" in change ? change.approval !== page.approval : page.requiresApproval)
      throw new ScheduleConflict(changed);
  }
  if (!page.available && !current.options.enabled) throw new ScheduleConflict(unavailable);
  ensureAction(change, page);
  return {
    revision: randomUUID(),
    options,
    // Only a deliberate settings save may approve a different pair. A pause
    // retains the original pins even if no Arr instance can be reached.
    pins: action === "pause" ? current.pins : selectedPins(options, pins),
    paused: options.enabled && (action ? action === "pause" : current.paused),
    requested: action === "run" ? now : 0,
  };
}

function save(db: DatabaseSync, next: SavedSchedule) {
  db.prepare(
    `INSERT INTO search_schedule (id, revision, options, pins, paused, requested)
    VALUES (1, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET
    revision=excluded.revision, options=excluded.options, pins=excluded.pins,
    paused=excluded.paused, requested=excluded.requested`,
  ).run(next.revision, JSON.stringify(next.options), JSON.stringify(next.pins), Number(next.paused), next.requested);
}

export async function searchSchedule(guard: () => void, change?: ScheduleChange): Promise<SearchSchedulePage> {
  // Deployment switches prevent activation, but an administrator can still
  // inspect and stop a saved schedule while its controller is switched off.
  const db = await searchRequestDatabase(!change);
  try {
    if (!db || !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='search_schedule'").get()) {
      if (change) throw new ScheduleConflict(unavailable);
      return status(initial(), false, {}, null);
    }
    const allowed = searchEnabled() && !(await pluginActionError("arr"));
    // The controller owns the schema. Read the revision, approval pins and
    // report in one snapshot, with no async gap between validation and commit.
    db.exec(change ? "PRAGMA synchronous=FULL; BEGIN IMMEDIATE" : "BEGIN");
    const now = Math.floor(Date.now() / 1000);
    const current = currentSchedule(db);
    const available = allowed && controllerReady(db, now);
    const pins = available ? bindings(db) : {};
    const value = db
      .prepare(
        `SELECT report FROM schedule_report
      WHERE id=1 AND revision=? AND length(report)<=65536`,
      )
      .get(current.revision)?.report;
    const page = status(current, available, pins, publicScheduleReport(value, now));
    if (!change) {
      guard();
      return page;
    }
    const next = applyChange(change, current, page, pins, now);
    guard();
    save(db, next);
    db.exec("COMMIT");
    return status(next, available, pins, null);
  } finally {
    db?.close();
  } // A rejected mutation rolls back on close.
}
