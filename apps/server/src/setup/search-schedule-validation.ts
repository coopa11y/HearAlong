import { Ajv } from "ajv";
import {
  defaultSearchSchedule,
  searchScheduleLimits,
  searchScheduleReasons,
  type SearchScheduleAction,
  type SearchScheduleOptions,
  type SearchScheduleReport,
} from "@hearalong/shared";
import { validSearchIdentity, validSearchPin } from "./companion-search-requests.js";

const schema = new Ajv({ strict: true, ownProperties: true });
const flag = { type: "boolean" };
const integer = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
const count = integer(0, Number.MAX_SAFE_INTEGER);
const time = integer(0, 253402300799);
const nullable = (value: object) => ({ anyOf: [value, { type: "null" }] });

const checkOptions = schema.compile<SearchScheduleOptions>({
  type: "object",
  additionalProperties: false,
  required: Object.keys(defaultSearchSchedule),
  properties: {
    enabled: flag,
    radarr: flag,
    sonarr: flag,
    prioritizeNew: flag,
    backfill: flag,
    ...Object.fromEntries(
      Object.entries(searchScheduleLimits).map(([field, [min, max]]) => [field, integer(min, max)]),
    ),
  },
});

export function validScheduleOptions(value: unknown): value is SearchScheduleOptions {
  return checkOptions(value) && (!value.enabled || value.radarr || value.sonarr);
}

export type ScheduleChange = { revision: string } & (
  { options: SearchScheduleOptions; approval?: string } | { action: SearchScheduleAction }
);
export class ScheduleInputError extends Error {}

export function parseScheduleChange(value: unknown, method: string): ScheduleChange {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("revision" in value) ||
    typeof value.revision !== "string"
  ) {
    throw new ScheduleInputError("Send the current revision and one schedule change.");
  }
  const size = Object.keys(value).length;
  if (method === "PUT" && "options" in value && validScheduleOptions(value.options)) {
    if (value.options.enabled) {
      if (size !== 3 || !("approval" in value) || !validSearchPin(value.approval)) {
        throw new ScheduleInputError("Refresh the schedule and confirm the current Arr connections.");
      }
      return { revision: value.revision, options: value.options, approval: value.approval };
    }
    if (size === 2) return { revision: value.revision, options: value.options };
  }
  if (
    method === "POST" &&
    size === 2 &&
    "action" in value &&
    (value.action === "pause" || value.action === "resume" || value.action === "run")
  ) {
    return { revision: value.revision, action: value.action };
  }
  throw new ScheduleInputError(
    "Check the scheduled search limits and choose at least one Arr pair when enabling searches.",
  );
}

const fields = {
  checkedAt: time,
  nextRun: nullable(time),
  lastRun: nullable(time),
  eligible: count,
  cooldown: count,
  used: count,
  downloads: nullable(count),
  pendingImports: integer(0, 10000),
  submitted: count,
  skipped: count,
  running: flag,
  reason: { type: "string" },
  preview: {
    type: "array",
    maxItems: 20,
    items: {
      type: "object",
      required: ["identity", "label"],
      properties: { identity: { type: "string" }, label: { type: "string", maxLength: 240 } },
    },
  },
};
const validReport = schema.compile<SearchScheduleReport>({
  type: "object",
  properties: fields,
  required: Object.keys(fields),
});

// Only display known reason messages and bounded candidate labels, not raw worker diagnostics.
export function publicScheduleReport(value: unknown, now: number): SearchScheduleReport | null {
  if (typeof value !== "string" || value.length > 65536) return null;
  let data: unknown;
  try {
    data = JSON.parse(value);
  } catch {
    return null;
  }
  if (
    !validReport(data) ||
    !Object.hasOwn(searchScheduleReasons, data.reason) ||
    data.checkedAt < now - 120 ||
    data.checkedAt > now + 30 ||
    !data.preview.every(row => validSearchIdentity(row.identity))
  )
    return null;
  const reason = searchScheduleReasons[data.reason as keyof typeof searchScheduleReasons];
  const {
    checkedAt,
    nextRun,
    lastRun,
    eligible,
    cooldown,
    used,
    downloads,
    pendingImports,
    submitted,
    skipped,
    running,
  } = data;
  return {
    checkedAt,
    nextRun,
    lastRun,
    eligible,
    cooldown,
    used,
    downloads,
    pendingImports,
    submitted,
    skipped,
    running,
    reason,
    preview: data.preview.map(({ identity, label }) => ({ identity, label })),
  };
}
