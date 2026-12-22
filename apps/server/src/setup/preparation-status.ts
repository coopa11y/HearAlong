import { createHash } from "node:crypto";
import path from "node:path";
import type { AudioPreparationIssue, AudioPreparationRetryOutcome, AudioPreparationStatus } from "@hearalong/shared";
import type { SetupStore } from "./store.js";
import { companionPathsOverride } from "../path-overrides.js";
import { preparationStateFile } from "../preparation-config.js";
import { pendingIssueIds, readRegularJson, retryRevisionPattern } from "./preparation-control.js";
export { queueAudioPreparationRetry } from "./preparation-control.js";

const maxStateBytes = 8 * 1024 * 1024;
const maxIssues = 25;
const statusOperations = new WeakMap<SetupStore, Promise<AudioPreparationStatus>>();

interface MonitorState {
  lastCycle?: unknown;
  readySignatures?: unknown;
  readyCount?: unknown;
  records?: unknown;
  retryOutcomes?: unknown;
  healthError?: unknown;
  storage?: unknown;
  mappingError?: unknown;
}

const mappingFields = new Set([
  "canonicalPath",
  "normalPath",
  "outputGroup",
  "mediaType",
  "companionPath",
  "companionCanonicalPath",
  "overlayPath",
  "configuration",
]);
const storageAdvice = {
  "byte-limit":
    "Preparation paused for storage. Increase HEARALONG_ALIGNED_AUDIO_MAX_BYTES and recreate the worker, or free prepared-audio space.",
  "free-space": "Preparation paused. Free disk space on the prepared-audio volume to restore the minimum reserve.",
  generations:
    "Preparation paused for recent generations. The worker will retry after the six-hour playback grace period.",
};

function storageStatus(raw: unknown): AudioPreparationStatus["storage"] {
  if (!raw || typeof raw !== "object") return;
  const { usedBytes, limitBytes, freeBytes, reserveBytes, blocked } = raw as NonNullable<
    AudioPreparationStatus["storage"]
  >;
  if (![usedBytes, limitBytes, freeBytes, reserveBytes].every(bytes => Number.isSafeInteger(bytes) && bytes >= 0))
    return;
  return {
    usedBytes,
    limitBytes,
    freeBytes,
    reserveBytes,
    ...(typeof blocked === "string" && Object.hasOwn(storageAdvice, blocked) ? { blocked } : {}),
  };
}

interface MonitorRecord {
  issueCode?: unknown;
  attempts?: unknown;
  lastError?: unknown;
  reason?: unknown;
  actionPending?: unknown;
  reviewRequired?: unknown;
  lastAttempt?: unknown;
}
const readState = () => readRegularJson<MonitorState>(preparationStateFile(), maxStateBytes);
const isoTime = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 8.64e12
    ? new Date(value * 1000).toISOString()
    : null;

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
  return Object.entries(state.records).some(
    ([source, record]) =>
      needsReview(record) && (record as MonitorRecord | null)?.issueCode !== "missing-input" && issueId(source) === id,
  );
}

export function issueTitle(sourcePath: string): string {
  const filename = path.posix.basename(sourcePath).replace(/\.[^.]+$/, "");
  const parent = path.posix.basename(path.posix.dirname(sourcePath));
  if (/^(season\s+\d+|specials)$/i.test(parent)) {
    const episode = filename.match(
      /^(.*?)\s+-\s+(S\d{1,2}E\d{1,3})\s+-\s+(.*?)(?=\s+\[|\s+(?:WEB|BluRay|HDTV|DVD|Remux)|$)/i,
    );
    const [, series, number, title] = episode ?? [];
    if (series && number && title)
      return `${series.replace(/\s+\(\d{4}\)$/, "")} ${number}: ${title}`.replace(/\s+/g, " ").trim();
  }
  if (parent && filename.toLocaleLowerCase().startsWith(parent.toLocaleLowerCase())) return parent;
  return filename.replace(/[._]+/g, " ").replace(/\s+/g, " ").trim() || "Media item";
}

function issue(sourcePath: string, value: unknown): AudioPreparationIssue {
  const record = value && typeof value === "object" ? (value as MonitorRecord) : {};
  const failed = typeof record.lastError === "string";
  const lastAttempt = isoTime(record.lastAttempt);
  return {
    id: issueId(sourcePath),
    title: issueTitle(sourcePath.slice(-4096)),
    retryable: record.issueCode !== "missing-input",
    reason:
      record.issueCode === "missing-input"
        ? "Restore the missing source files before retrying preparation."
        : record.issueCode === "invalid-audio"
          ? "The prepared audio failed verification. Retry to rebuild it from the source files."
          : failed
            ? "Companion Audio preparation could not complete. Ask an operator to check the private worker logs."
            : "Companion Audio could not verify an aligned track for this title.",
    attempts: typeof record.attempts === "number" && Number.isFinite(record.attempts) ? record.attempts : 0,
    error: failed,
    actionPending: record.actionPending === true,
    ...(lastAttempt ? { lastAttempt } : {}),
  };
}

/** Request revisions identify worker outcomes independently of the capped issue list. */
export async function audioPreparationRetryOutcome(
  revision: string,
): Promise<"queued" | "unavailable" | AudioPreparationRetryOutcome> {
  if (!retryRevisionPattern.test(revision)) throw new Error("Invalid audio preparation retry revision.");
  try {
    const state = await readState();
    const lastCycle = isoTime(state?.lastCycle);
    if (!lastCycle || Date.now() - Date.parse(lastCycle) > heartbeatBudget()) return "unavailable";
    const value =
      state.retryOutcomes && typeof state.retryOutcomes === "object"
        ? (state.retryOutcomes as Record<string, unknown>)[revision]
        : null;
    return value === "verified" || value === "needs-review" || value === "source-unavailable" ? value : "queued";
  } catch {
    return "unavailable";
  }
}
export function heartbeatBudget(): number {
  const seconds = Number(process.env.HEARALONG_WORKER_STALE_SECONDS ?? "14400");
  return Number.isFinite(seconds) && seconds >= 60 ? seconds * 1000 : 14_400_000;
}

export function audioPreparationStatus(store: SetupStore, offset = 0): Promise<AudioPreparationStatus> {
  if (offset) return loadStatus(store, offset);
  const current = statusOperations.get(store);
  if (current) return current;
  const result = loadStatus(store).finally(() => statusOperations.delete(store));
  statusOperations.set(store, result);
  return result;
}

function workerHealth(value: MonitorState, reviewCount: number) {
  const lastCycle = isoTime(value.lastCycle);
  const storage = storageStatus(value.storage);
  const mappingError =
    typeof value.mappingError === "string" && mappingFields.has(value.mappingError)
      ? `Preparation paused: check ${value.mappingError} in HEARALONG_PREPARATION_MAPPINGS against Media servers → Primary media folders and the worker mounts.`
      : undefined;
  const policyUnreadable = value.healthError === "policy-permissions";
  const stale =
    policyUnreadable ||
    !lastCycle ||
    Date.now() - Date.parse(lastCycle) > heartbeatBudget() ||
    Date.parse(lastCycle) > Date.now() + 60_000;
  const message = policyUnreadable
    ? "The preparation worker cannot read the shared policy. Check the read-only mount and group 1000."
    : stale
      ? "The preparation worker has not reported recently. Check the worker, especially if a long job is running."
      : mappingError
        ? mappingError
        : storage?.blocked
          ? storageAdvice[storage.blocked]
          : reviewCount
            ? `${reviewCount} item${reviewCount === 1 ? " needs" : "s need"} preparation review.`
            : "Audio preparation is healthy.";
  return {
    lastCycle,
    heartbeat: stale ? ("stale" as const) : ("current" as const),
    message,
    ...(mappingError ? { mappingError } : {}),
    ...(storage ? { storage } : {}),
  };
}

async function loadStatus(store: SetupStore, offset = 0): Promise<AudioPreparationStatus> {
  const configuredPairs = (companionPathsOverride()?.mappings ?? store.configuration.companionAudio.pathMappings)
    .length;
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
  const ready =
    typeof value.readyCount === "number" && Number.isSafeInteger(value.readyCount) && value.readyCount >= 0
      ? value.readyCount
      : value.readySignatures && typeof value.readySignatures === "object"
        ? Object.keys(value.readySignatures).length
        : 0;
  const recordEntries =
    value.records && typeof value.records === "object" ? Object.entries(value.records as Record<string, unknown>) : [];
  const pending = await pendingIssueIds().catch(() => new Set<string>());
  const review = recordEntries.filter(([, record]) => needsReview(record));
  const page = reviewPage(review, pending, offset);
  const errors = review.filter(([, record]) => typeof (record as MonitorRecord | null)?.lastError === "string").length;
  return {
    available: true,
    configuredPairs,
    ready,
    reviewRequired: review.length,
    issueOffset: offset,
    ...page,
    errors,
    ...workerHealth(value, review.length),
    queued: pending.size,
  };
}

function reviewPage(review: [string, unknown][], pending: Set<string>, offset: number) {
  const signature = createHash("sha256");
  const queue = createHash("sha256").update(JSON.stringify([...pending].sort()));
  const copies = new Map<string, number>();
  const page: { row: AudioPreparationIssue; copy: number }[] = [];
  for (const [index, [source, record]] of review.entries()) {
    const item = record as MonitorRecord | null;
    signature.update(JSON.stringify([source, item?.issueCode, item?.attempts, item?.lastAttempt]));
    // Changes to controls must refresh open pages, not resurrect dismissed alerts.
    queue.update(JSON.stringify([item?.actionPending === true, typeof item?.lastError === "string"]));
    const title = issueTitle(source.slice(-4096));
    const copy = (copies.get(title) ?? 0) + 1;
    copies.set(title, copy);
    if (index >= offset && index < offset + maxIssues) page.push({ row: issue(source, record), copy });
  }
  const issues = page.map(({ row, copy }) => ({
    ...row,
    actionPending: row.actionPending || pending.has(row.id),
    title: (copies.get(row.title) ?? 0) > 1 ? `${row.title} (copy ${copy})` : row.title,
  }));
  return { issues, issueRevision: signature.digest("hex"), queueRevision: queue.digest("hex") };
}
