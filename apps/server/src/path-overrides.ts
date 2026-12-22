import path from "node:path";
import type { CompanionAudioPathMapping, MediaPathMapping, PathOverride } from "@hearalong/shared";

type Override<T> = { status: PathOverride; mappings: T[]; issue?: string };

// Never use a partial override or silently fall back to a different saved root.
// The decoder still checks readability and containment on the actual file.
function override<T>(name: string, parse: (row: Record<string, unknown>) => T, validate: (rows: T[]) => void) {
  let previous: string | undefined;
  let cached: Override<T> | undefined;
  return (): Override<T> | undefined => {
    const raw = process.env[name]?.trim();
    if (raw === previous) return cached;
    previous = raw;
    if (!raw) return (cached = undefined);
    try {
      const rows: unknown = JSON.parse(raw);
      if (!Array.isArray(rows) || rows.length > 128) throw new Error();
      if (!rows.length) return (cached = undefined);
      const mappings = rows.map(parse);
      validate(mappings);
      return (cached = { status: "managed", mappings });
    } catch (error) {
      const issue =
        error instanceof DuplicateRoot
          ? error.advice
          : error instanceof SyntaxError
            ? "Provide a JSON array."
            : error instanceof Error && error.message;
      return (cached = { status: "invalid", mappings: [], issue: issue || "Provide up to 128 valid folder pairs." });
    }
  };
}

export function directory(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  const paths =
    process.platform === "win32" && path.win32.isAbsolute(value) && !value.startsWith("/") ? path.win32 : path.posix;
  if (!paths.isAbsolute(value) || value.split(/[/\\]/).includes("..") || [...value].some(ch => ch.charCodeAt(0) < 32)) {
    throw new Error("Use an absolute media folder without parent-directory references.");
  }
  const normalized = paths.normalize(value);
  return normalized === paths.parse(normalized).root ? normalized : normalized.replace(/[/\\]$/, "");
}

class DuplicateRoot extends Error {
  readonly advice: string;

  constructor(label: string, first: number, second: number) {
    super(`Each ${label} must be unique. Remove the duplicate folder mapping.`);
    this.advice = `Rows ${first} and ${second} use the same ${label}. Keep one canonical mapping or mount each alias at a different folder.`;
  }
}

function unique(roots: string[], label: string) {
  const seen = new Map<string, number>();
  for (const [index, root] of roots.entries()) {
    const previous = seen.get(root);
    if (previous !== undefined) throw new DuplicateRoot(label, previous + 1, index + 1);
    seen.set(root, index);
  }
}

export function validatePrimaryRoots(rows: MediaPathMapping[]) {
  unique(
    rows.map(row => row.embyPath),
    "media server folder",
  );
  unique(
    rows.map(row => row.containerPath),
    "HearAlong folder",
  );
}

export function outputGroup(raw: unknown): string | undefined {
  if (raw === undefined) return;
  if (typeof raw === "string") {
    const group = raw.trim();
    if (
      group.length <= 128 &&
      group !== "." &&
      group !== ".." &&
      !/[\\/:]/.test(group) &&
      ![...group].some(character => character.charCodeAt(0) < 32)
    )
      return group || undefined;
  }
  throw new Error("The aligned-audio group must be a single directory name.");
}

export const primaryPathsOverride = override<MediaPathMapping>(
  "HEARALONG_MEDIA_PATH_MAPPINGS",
  row => {
    const alignedAudioGroup = outputGroup(row.alignedAudioGroup);
    return {
      embyPath: directory(row.embyPath),
      containerPath: directory(row.containerPath),
      readable: true,
      ...(alignedAudioGroup ? { alignedAudioGroup } : {}),
    };
  },
  validatePrimaryRoots,
);

export const companionPathsOverride = override<CompanionAudioPathMapping>(
  "HEARALONG_COMPANION_PATH_MAPPINGS",
  row => ({
    normalPath: directory(row.normalPath),
    companionPath: directory(row.companionPath),
    readable: true,
  }),
  rows =>
    unique(
      rows.map(row => row.normalPath),
      "primary folder",
    ),
);
