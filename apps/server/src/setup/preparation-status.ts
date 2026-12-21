import { createHash } from "node:crypto";
import path from "node:path";
import type { AudioPreparationIssue, AudioPreparationRetryOutcome, AudioPreparationStatus } from "@hearalong/shared";
import type { SetupStore } from "./store.js";
import { companionPathsOverride } from "../path-overrides.js";
import { preparationStateFile } from "../preparation-config.js";
import { pendingIssueIds, readRegularJson, retryRevisionPattern } from "./preparation-control.js";
export { queueAudioPreparationRetry } from "./preparation-control.js";

const maxStateBytes = 8 * 1024 * 1024;
const maxIssues = 250;
const statusOperations = new WeakMap<SetupStore, Promise<AudioPreparationStatus>>();

interface MonitorState {
  lastCycle?: unknown;
  readySignatures?: unknown;
  readyCount?: unknown;
  records?: unknown;
  retryOutcomes?: unknown;
  healthError?: unknown;
}

interface MonitorRecord {
  attempts?: unknown;
  lastError?: unknown;
  reason?: unknown;
  actionPending?: unknown;
  reviewRequired?: unknown;
  lastAttempt?: unknown;
}
const readState = () => readRegularJson<MonitorState>(preparationStateFile(), maxStateBytes);
const isoTime = (value: unknown) => typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 8.64e12
  ? new Date(value * 1000).toISOString() : null;

export const issueId = (sourcePath: string) => createHash("sha256").update(sourcePath).digest("hex");

function needsReview(record: unknown): boolean {
  return !record || typeof record !== "object" || (record as MonitorRecord).reviewRequired !== false;
}

export async function hasPreparationIssue(id: string): Promise<boolean> {
  if (!/^[a-f0-9]{64}$/.test(id)) return false;
  const state = await readState().catch(() => null);
  if (!state?.records || typeof state.records !== "object" || Array.isArray(state.records)) {
    throw new Error("Waiting for worker status. Try again when status is available.");
  }
  return Object.entries(state.records).some(([source, record]) => needsReview(record) && issueId(source) === id);
}

export function issueTitle(sourcePath: string): string {
  const filename = path.posix.basename(sourcePath).replace(/\.[^.]+$/, "");
  const parent = path.posix.basename(path.posix.dirname(sourcePath));
  if (/^(season\s+\d+|specials)$/i.test(parent)) {
    const episode = filename.match(/^(.*?)\s+-\s+(S\d{1,2}E\d{1,3})\s+-\s+(.*?)(?=\s+\[|\s+(?:WEB|BluRay|HDTV|DVD|Remux)|$)/i);
    const [, series, number, title] = episode ?? [];
    if (series && number && title) return `${series.replace(/\s+\(\d{4}\)$/, "")} ${number}: ${title}`.replace(/\s+/g, " ").trim();
  }
  if (parent && filename.toLocaleLowerCase().startsWith(parent.toLocaleLowerCase())) return parent;
  return filename.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim() || "Media item";
}

function issue(sourcePath: string, value: unknown): AudioPreparationIssue {
  const record = value && typeof value === "object" ? value as MonitorRecord : {};
  const failed = typeof record.lastError === "string";
  const lastAttempt = isoTime(record.lastAttempt);
  return {
    id: issueId(sourcePath),
    title: issueTitle(sourcePath.slice(-4096)),
    reason: failed ? "Companion Audio preparation could not complete. Ask an operator to check the private worker logs."
      : "Companion Audio could not verify an aligned track for this title.",
    attempts: typeof record.attempts === "number" && Number.isFinite(record.attempts) ? record.attempts : 0,
    error: failed,
    actionPending: record.actionPending === true,
    ...(lastAttempt ? { lastAttempt } : {}),
  };
}

/** Request revisions identify worker outcomes independently of the capped issue list. */
export async function audioPreparationRetryOutcome(revision: string): Promise<"queued" | "unavailable" | AudioPreparationRetryOutcome> {
  if (!retryRevisionPattern.test(revision)) throw new Error("Invalid audio preparation retry revision.");
  try {
    const state = await readState();
    const lastCycle = isoTime(state?.lastCycle);
    if (!lastCycle || Date.now() - Date.parse(lastCycle) > heartbeatBudget()) return "unavailable";
    const value = state.retryOutcomes && typeof state.retryOutcomes === "object"
      ? (state.retryOutcomes as Record<string, unknown>)[revision] : null;
    return value === "verified" || value === "needs-review" || value === "source-unavailable" ? value : "queued";
  } catch { return "unavailable"; }
}
export function heartbeatBudget(): number {
  const seconds = Number(process.env.HEARALONG_WORKER_STALE_SECONDS ?? "14400");
  return Number.isFinite(seconds) && seconds >= 60 ? seconds * 1000 : 14_400_000;
}

export function audioPreparationStatus(store: SetupStore): Promise<AudioPreparationStatus> {
  const current = statusOperations.get(store);
  if (current) return current;
  const result = loadStatus(store).finally(() => statusOperations.delete(store));
  statusOperations.set(store, result);
  return result;
}

async function loadStatus(store: SetupStore): Promise<AudioPreparationStatus> {
  const configuredPairs = (companionPathsOverride()?.mappings ?? store.configuration.companionAudio.pathMappings).length;
  let value: MonitorState;
  try {
    value = await readState();
    if (!value || typeof value !== "object") throw new Error("Invalid monitor state.");
  } catch {
    return {
      available: false,
      configuredPairs,
      ready: 0,
      reviewRequired: 0,
      errors: 0,
      lastCycle: null,
      message: "The preparation worker has not published readable status within the size limit.",
      issues: [],
    };
  }
  const ready = typeof value.readyCount === "number" && Number.isSafeInteger(value.readyCount) && value.readyCount >= 0
    ? value.readyCount
    : value.readySignatures && typeof value.readySignatures === "object" ? Object.keys(value.readySignatures).length : 0;
  const recordEntries = value.records && typeof value.records === "object"
    ? Object.entries(value.records as Record<string, unknown>)
    : [];
  const pending = await pendingIssueIds().catch(() => new Set<string>());
  const review = recordEntries.filter(([, record]) => needsReview(record));
  const rawIssues = review.slice(0, maxIssues).map(([sourcePath, record]) => {
    const item = issue(sourcePath, record);
    return pending.has(item.id) ? { ...item, actionPending: true } : item;
  });
  const titleCounts = new Map<string, number>();
  for (const item of rawIssues) titleCounts.set(item.title, (titleCounts.get(item.title) ?? 0) + 1);
  const titlePositions = new Map<string, number>();
  const issues = rawIssues.map((item) => {
    if ((titleCounts.get(item.title) ?? 0) < 2) return item;
    const position = (titlePositions.get(item.title) ?? 0) + 1;
    titlePositions.set(item.title, position);
    return { ...item, title: `${item.title} (copy ${position})` };
  });
  const errors = review.filter(([, record]) => typeof (record as MonitorRecord | null)?.lastError === "string").length;
  const timestamp = isoTime(value.lastCycle);
  const policyUnreadable = value.healthError === "policy-permissions";
  const stale = policyUnreadable || !timestamp || Date.now() - Date.parse(timestamp) > heartbeatBudget() || Date.parse(timestamp) > Date.now() + 60_000;
  return {
    available: true,
    configuredPairs,
    ready,
    reviewRequired: review.length,
    errors,
    lastCycle: timestamp,
    heartbeat: stale ? "stale" : "current",
    queued: pending.size,
    message: policyUnreadable ? "The preparation worker cannot read the shared policy. Check the read-only mount and group 1000."
      : stale ? "The preparation worker has not reported recently. Check the worker, especially if a long job is running."
      : review.length
      ? `${review.length} item${review.length === 1 ? " needs" : "s need"} preparation review.${review.length > maxIssues ? ` Showing the first ${maxIssues}.` : ""}`
      : "Audio preparation is healthy.",
    issues,
  };
}
