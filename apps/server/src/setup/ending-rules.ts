import { randomUUID } from "node:crypto";
import { lstat, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EndingRule, EndingRuleSettingsState, MediaPathMapping } from "@hearalong/shared";
import { issueId, issueTitle } from "./preparation-status.js";
import { readRegularJson } from "./preparation-control.js";
import { preparationStateFile } from "../preparation-config.js";
import { endingSource, titlePage, type TitleQuery } from "./ending-titles.js";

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

export async function readEndingSettings(
  query: TitleQuery = { filter: "", offset: 0 },
): Promise<EndingRuleSettingsState> {
  const [rules, state] = await Promise.all([readObject(filePath()), readObject(preparationStateFile())]);
  const { sources, more, indexUnavailable } = await titlePage(state, rules, query);
  const fallback = normalize(rules[defaultKey]);
  return {
    defaultPercentage: fallback?.mode === "percentage" ? fallback.value : null,
    more,
    indexUnavailable,
    titles: sources.map(source => ({
      id: issueId(source),
      title: issueTitle(source),
      rule: normalize(rules[source]),
    })),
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

async function writeRule(id: string, value: unknown, guard: () => void, paths: MediaPathMapping[]): Promise<void> {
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
  const source = isDefault
    ? defaultKey
    : await endingSource(id, await readObject(preparationStateFile()), rules, paths);
  if (!source) throw new Error("This title is no longer verified. Refresh after the next preparation scan.");
  if (rule === null) delete rules[source];
  else rules[source] = rule;
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    const content = JSON.stringify(rules, null, 2);
    if (Buffer.byteLength(content) > 8 * 1024 * 1024)
      throw new Error("Ending rules are full. Remove an unused override before adding another.");
    await writeFile(temporary, content, { flag: "wx", mode: 0o640 });
    guard();
    await rename(temporary, filename);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function saveEndingRule(
  id: string,
  value: unknown,
  guard = () => {},
  paths: MediaPathMapping[] = [],
): Promise<void> {
  const result = pendingWrite.then(() => writeRule(id, value, guard, paths));
  pendingWrite = result.catch(() => undefined);
  return result;
}
