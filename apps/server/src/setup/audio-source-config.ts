import { isPreparationTrack, type CompanionAudioPathMapping, type CompanionAudioSource, type CompanionAudioSources, type PreparationTrack } from "@hearalong/shared";
import { readableDirectory } from "./media-directories.js";
import { companionPathsOverride } from "../path-overrides.js";
import path from "node:path";

type Body = Record<string, unknown>;

export function parsePreparationTrack(raw: unknown): PreparationTrack | undefined {
  if (raw === undefined) return;
  if (!raw || typeof raw !== "object" || !("language" in raw) || !("kind" in raw) || typeof raw.language !== "string") {
    throw new Error("Choose a language and type for the prepared track.");
  }
  const track = { language: raw.language.trim().toLowerCase(), kind: raw.kind };
  if (!isPreparationTrack(track)) {
    throw new Error("Enter a three-letter audio language code and choose a valid track type.");
  }
  return track;
}

function parseSources(value: unknown, source: CompanionAudioSource): CompanionAudioSources | undefined {
  if (value === undefined) return;
  if (!value || typeof value !== "object" || Object.keys(value).length !== 3 ||
      !("embedded" in value) || typeof value.embedded !== "boolean" ||
      !("prepared" in value) || typeof value.prepared !== "boolean" ||
      !("separate" in value) || typeof value.separate !== "boolean") throw new Error("Choose valid audio sources.");
  const sources = { embedded: value.embedded, prepared: value.prepared, separate: value.separate };
  if (!Object.values(sources).some(Boolean) || (sources.separate && source === "embedded")) {
    throw new Error("Select at least one source and choose a format for separate files.");
  }
  return sources;
}

async function parseMappings(body: Body): Promise<CompanionAudioPathMapping[]> {
  const rows: unknown[] = Array.isArray(body.pathMappings) ? body.pathMappings : [];
  if (rows.length === 0 || rows.length > 128) throw new Error("Provide between 1 and 128 primary and companion path pairs.");
  const mappings: CompanionAudioPathMapping[] = [];
  const destinations = new Map<string, string>();
  for (const item of rows) {
    if (!item || typeof item !== "object") throw new Error("A companion-audio path pair is invalid.");
    const row = item as Body;
    const normalPath = typeof row.normalPath === "string" ? row.normalPath.trim() : "";
    const companionPath = typeof row.companionPath === "string" ? row.companionPath.trim() : "";
    if (!normalPath || !companionPath) throw new Error("Both normal and companion media paths are required.");
    const root = path.posix.normalize(normalPath).replace(/\/$/, "") || "/";
    const destination = path.posix.normalize(companionPath).replace(/\/$/, "") || "/";
    const previous = destinations.get(root);
    if (previous && previous !== destination) throw new Error("One primary folder cannot map to two companion folders.");
    if (previous) continue;
    destinations.set(root, destination);
    if (!(await readableDirectory(normalPath) && await readableDirectory(companionPath))) {
      throw new Error(`HearAlong must be able to read both ${normalPath} and ${companionPath}.`);
    }
    mappings.push({ normalPath, companionPath, readable: true });
  }
  return mappings;
}

export async function parseAudioSourceConfig(body: Body) {
  const source = body.source as CompanionAudioSource;
  if (!["embedded", "separate-library", "standalone-audio"].includes(source)) {
    throw new Error("Choose where HearAlong should find companion audio.");
  }
  const sources = parseSources(body.sources, source);
  const separate = sources ? sources.separate : source !== "embedded";
  const override = companionPathsOverride();
  if (override?.status === "invalid" && separate) throw new Error("Correct HEARALONG_COMPANION_PATH_MAPPINGS before using separate audio.");
  if (override && Array.isArray(body.pathMappings) && body.pathMappings.length) {
    throw new Error("Companion paths are managed by HEARALONG_COMPANION_PATH_MAPPINGS.");
  }
  // Source edits never accept or derive preparation policy, even for owners.
  return { source, sources, pathMappings: separate && !override ? await parseMappings(body) : undefined };
}

export function parseMinimumConfidence(raw: unknown): number {
  const minimumConfidence = Number(raw);
  if (!Number.isFinite(minimumConfidence) || minimumConfidence < 0.7 || minimumConfidence > 1) {
    throw new Error("Minimum confidence must be between 0.70 and 1.00.");
  }
  return minimumConfidence;
}
