import { randomUUID } from "node:crypto";
import { lstat, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EndingRule, EndingRuleSettingsState, EndingRuleTitle } from "@hearalong/shared";
import { issueId, issueTitle } from "./preparation-status.js";
import { readRegularJson } from "./preparation-control.js";
import { preparationStateFile } from "../preparation-config.js";

let pendingWrite = Promise.resolve();
const defaultKey = "$default";
const filePath = () => path.resolve(process.env.HEARALONG_ENDING_POLICY_PATH ?? "/worker-policy/endings.json");

async function readObject(filename: string): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await readRegularJson(filename, 8 * 1024 * 1024);
    if (!data || typeof data !== "object" || Array.isArray(data))
      throw new Error("Invalid companion ending settings file.");
    return data as Record<string, unknown>;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw error;
  }
}

function normalize(value: unknown): EndingRule | null {
  if (value === "strict") return { mode: "strict" };
  if (typeof value === "number" && Number.isFinite(value) && value >= 90 && value < 100)
    return { mode: "percentage", value };
  const seconds = (value as { seconds?: unknown } | null)?.seconds;
  if (typeof seconds === "number" && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 43_200)
    return { mode: "timestamp", value: seconds };
  return null;
}

async function loadTitles(rules: Record<string, unknown>): Promise<string[]> {
  const state = await readObject(preparationStateFile());
  const records = state.records && typeof state.records === "object" ? Object.keys(state.records) : [];
  const ready =
    state.readySignatures && typeof state.readySignatures === "object" ? Object.keys(state.readySignatures) : [];
  return [...new Set([...Object.keys(rules), ...records, ...ready])].filter(source => path.posix.isAbsolute(source));
}

async function endingRuleTitles(rules: Record<string, unknown>): Promise<EndingRuleTitle[]> {
  return (await loadTitles(rules))
    .map(source => ({
      id: issueId(source),
      title: issueTitle(source),
      rule: normalize(rules[source]),
    }))
    .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export async function readEndingSettings(): Promise<EndingRuleSettingsState> {
  const rules = await readObject(filePath());
  const fallback = normalize(rules[defaultKey]);
  return {
    defaultPercentage: fallback?.mode === "percentage" ? fallback.value : null,
    titles: await endingRuleTitles(rules),
  };
}

function validate(value: unknown): number | { seconds: number } | "strict" | null {
  if (value === null) return null;
  if (!value || typeof value !== "object") throw new Error("Choose an ending rule.");
  const rule = value as Partial<EndingRule>;
  if (rule.mode === "strict") return "strict";
  const raw = rule.mode === "timestamp" ? { seconds: rule.value } : rule.mode === "percentage" ? rule.value : undefined;
  if (!normalize(raw)) throw new Error("Enter a timestamp within twelve hours or a percentage from 90 to below 100.");
  return raw as number | { seconds: number };
}

async function writeRule(id: string, value: unknown, guard: () => void): Promise<void> {
  const isDefault = id === "default";
  if (!isDefault && !/^[a-f0-9]{64}$/.test(id)) throw new Error("Invalid media title.");
  const rule = validate(value);
  if (isDefault && rule !== null && typeof rule !== "number")
    throw new Error("The global rule must be a runtime percentage or off.");
  const filename = filePath();
  const directory = path.dirname(filename);
  const info = await lstat(directory);
  const privateOnPosix =
    process.platform === "win32" ||
    ((await realpath(directory)) === directory && info.uid === process.getuid?.() && !(info.mode & 0o022));
  if (!info.isDirectory() || !privateOnPosix) {
    throw new Error("Ending policies need an app-owned directory that is not writable by workers.");
  }
  const rules = await readObject(filename);
  const source = isDefault ? defaultKey : (await loadTitles(rules)).find(candidate => issueId(candidate) === id);
  if (!source) throw new Error("This title is no longer available in companion preparation.");
  if (rule === null) delete rules[source];
  else rules[source] = rule;
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(rules, null, 2), { flag: "wx", mode: 0o640 });
    guard();
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function saveEndingRule(id: string, value: unknown, guard = () => {}): Promise<void> {
  const result = pendingWrite.then(() => writeRule(id, value, guard));
  pendingWrite = result.catch(() => undefined);
  return result;
}
