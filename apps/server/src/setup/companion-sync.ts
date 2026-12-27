import { randomUUID } from "node:crypto";
import { lstat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { dirname, join } from "node:path";
import {
  isSyncReduction,
  type CompanionSyncOptions,
  type CompanionSyncPage,
  type CompanionSyncPair,
  type CompanionSyncSaved,
  type CompanionSyncUpdate,
} from "@hearalong/shared";
import { withArrIntake } from "./arr-intake.js";
import { pluginActionError } from "./plugin-policy.js";
import { readRegularJson } from "./preparation-control.js";
import { atomicWrite } from "./state-files.js";

const providers = ["radarr", "sonarr"] as const;
const states = new Set(["ready", "unavailable", "review", "running", "disabled"]);
const revisionPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const isRevision = (value: unknown): value is string => typeof value === "string" && revisionPattern.test(value);
const validPin = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const validId = (value: number) => Number.isInteger(value) && value > 0 && value <= 2147483647;
const record = (value: unknown): value is Record<string, unknown> =>
  Boolean(value && typeof value === "object" && !Array.isArray(value));
const sibling = (path?: string) => (path ? join(dirname(path), "companion-sync.json") : undefined);

export class SyncConflict extends Error {}

function validOptions(value: unknown): value is CompanionSyncOptions {
  if (!record(value)) return false;
  return Object.entries(value).every(
    ([provider, option]) =>
      (provider === "radarr" || provider === "sonarr") &&
      record(option) &&
      Object.keys(option).length === 4 &&
      validPin(option.pin) &&
      typeof option.profileId === "number" &&
      validId(option.profileId) &&
      typeof option.ongoing === "boolean" &&
      typeof option.backfill === "boolean" &&
      (option.ongoing || option.backfill),
  );
}

function validUpdate(value: unknown): value is CompanionSyncUpdate {
  return (
    record(value) &&
    Object.keys(value).length === 2 &&
    validOptions(value.options) &&
    (value.expectedRevision === null || isRevision(value.expectedRevision))
  );
}

async function readPolicy(filename?: string): Promise<Pick<CompanionSyncPage, "revision" | "options">> {
  if (!filename) return { revision: null, options: {} };
  try {
    const policy = await readRegularJson<unknown>(filename, 4096);
    if (
      !record(policy) ||
      policy.version !== 1 ||
      Object.keys(policy).length !== 3 ||
      !isRevision(policy.revision) ||
      !validOptions(policy.options)
    )
      throw new Error("Invalid catalog sync policy.");
    return { revision: policy.revision, options: policy.options };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { revision: null, options: {} };
  }
}

function publicIssues(issues: CompanionSyncPair["issues"]) {
  if (!Array.isArray(issues)) return [];
  return issues
    .slice(0, 10)
    .filter(
      issue =>
        issue &&
        validId(issue.externalId) &&
        typeof issue.title === "string" &&
        ["monitor", "add", "invalid"].includes(issue.reason),
    )
    .map(({ title, externalId, reason }) => ({ title: title.slice(0, 240), externalId, reason }));
}

// Only project the controller's public status fields. Never forward credentials or raw Arr replies.
function checkedPair(pair: CompanionSyncPair): CompanionSyncPair | undefined {
  const { pin, state, profiles, checkedAt, added, updated, skipped, failed } = pair;
  if (
    !validPin(pin) ||
    !states.has(state) ||
    !Array.isArray(profiles) ||
    profiles.length > 100 ||
    ![checkedAt, added, updated, skipped, failed].every(n => Number.isSafeInteger(n) && n >= 0) ||
    !Number.isFinite(new Date(checkedAt * 1000).getTime()) ||
    profiles.some(
      p => !p || !validId(p.id) || typeof p.name !== "string" || !p.name.trim() || [...p.name].length > 120,
    ) ||
    new Set(profiles.map(p => p.id)).size !== profiles.length
  )
    return undefined;
  const age = Math.floor(Date.now() / 1000) - checkedAt;
  const offline = state === "unavailable" || age < -30 || age > 180;
  return {
    pin,
    state: offline ? "unavailable" : state,
    checkedAt,
    added,
    updated,
    skipped,
    failed,
    ...(validPin(pair.issueRevision) ? { issueRevision: pair.issueRevision } : {}),
    issues: publicIssues(pair.issues),
    profiles: offline ? [] : profiles.map(({ id, name }) => ({ id, name })),
  };
}

export async function readCompanionSync(): Promise<CompanionSyncPage> {
  const policyFile = sibling(process.env.HEARALONG_INVENTORY_POLICY_FILE);
  const statusFile = sibling(process.env.HEARALONG_INVENTORY_DB);
  const page: CompanionSyncPage = { ...(await readPolicy(policyFile)), enabled: false, pairs: {} };
  if (!statusFile || !policyFile || process.env.HEARALONG_COMPANION_SYNC !== "1") return page;
  const status = await readRegularJson<{ version: number; enabled: boolean; pairs: CompanionSyncPage["pairs"] }>(
    statusFile,
    320 * 1024,
  ).catch(() => null);
  if (status?.version !== 1 || status.enabled !== true || !record(status.pairs) || (await pluginActionError("arr")))
    return page;
  page.enabled = true;
  for (const provider of providers) {
    const pair = status.pairs[provider];
    const safe = pair && checkedPair(pair);
    if (safe) page.pairs[provider] = safe;
  }
  return page;
}

export async function syncIssuePage(provider: string, revision: string, offset: number) {
  if (
    (provider !== "radarr" && provider !== "sonarr") ||
    !validPin(revision) ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % 10
  )
    throw new Error("Invalid issue page.");
  const page = await readCompanionSync();
  const pair = page.pairs[provider];
  if (!page.enabled || pair?.issueRevision !== revision || offset >= pair.failed) throw new SyncConflict();
  const filename = join(dirname(process.env.HEARALONG_INVENTORY_DB!), `companion-sync-${provider}.sqlite`);
  if (!(await lstat(filename)).isFile()) throw new SyncConflict();
  const db = new DatabaseSync(filename, { readOnly: true, timeout: 500 });
  try {
    db.exec("PRAGMA trusted_schema=OFF");
    const rows = db
      .prepare(
        `SELECT external AS externalId, label AS title, reason FROM issues
      WHERE position >= ? AND EXISTS (SELECT 1 FROM snapshot WHERE revision=?) ORDER BY position LIMIT 10`,
      )
      .all(offset, revision);
    const issues = publicIssues(rows as unknown as CompanionSyncPair["issues"]);
    if (issues.length !== Math.min(10, pair.failed - offset)) throw new SyncConflict();
    return issues;
  } finally {
    db.close();
  }
}

export function saveCompanionSync(input: unknown, guard: () => void): Promise<CompanionSyncSaved> {
  return withArrIntake(async () => {
    if (!validUpdate(input)) throw new Error("Invalid catalog sync options.");
    const filename = sibling(process.env.HEARALONG_INVENTORY_POLICY_FILE);
    if (!filename || filename === sibling(process.env.HEARALONG_INVENTORY_DB)) {
      throw new SyncConflict("Catalog sync needs separate policy and controller state mounts.");
    }
    const current = await readCompanionSync();
    if (input.expectedRevision !== current.revision) {
      throw new SyncConflict("Catalog sync settings changed. Refresh before saving.");
    }
    for (const provider of providers) {
      const next = input.options[provider];
      if (!next || isSyncReduction(next, current.options[provider])) continue;
      const pair = current.pairs[provider];
      if (
        !current.enabled ||
        !pair ||
        pair.state === "unavailable" ||
        pair.pin !== next.pin ||
        !pair.profiles.some(profile => profile.id === next.profileId)
      ) {
        throw new SyncConflict("Check the Arr connection and companion profile, then refresh before saving.");
      }
    }
    const saved = { revision: randomUUID(), options: input.options };
    await atomicWrite(filename, { version: 1, ...saved }, 0o640, guard);
    return saved;
  });
}
