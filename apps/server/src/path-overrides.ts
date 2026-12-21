import path from "node:path";
import type { CompanionAudioPathMapping, MediaPathMapping, PathOverride } from "@hearalong/shared";

type Override<T> = { status: PathOverride; mappings: T[] };

// Never use a partial override or silently fall back to a different saved root.
// The decoder still checks readability and containment on the actual file.
function override<T>(name: string, parse: (row: Record<string, unknown>) => T, root: (row: T) => string) {
  let previous: string | undefined;
  let cached: Override<T> | undefined;
  return (): Override<T> | undefined => {
    const raw = process.env[name]?.trim();
    if (raw === previous) return cached;
    previous = raw;
    if (!raw) return cached = undefined;
    try {
      const rows: unknown = JSON.parse(raw);
      if (!Array.isArray(rows) || rows.length > 128) throw new Error();
      if (!rows.length) return cached = undefined;
      const mappings = rows.map(parse);
      const roots = mappings.map(item => path.posix.normalize(root(item)).replace(/\/$/, ""));
      if (new Set(roots).size !== roots.length) throw new Error();
      return cached = { status: "managed", mappings };
    } catch {
      return cached = { status: "invalid", mappings: [] };
    }
  };
}

function directory(raw: unknown): string {
  if (typeof raw !== "string" || raw.includes("\0") || !path.isAbsolute(raw.trim())) throw new Error();
  return raw.trim();
}

export function outputGroup(raw: unknown): string | undefined {
  if (raw === undefined) return;
  if (typeof raw === "string") {
    const group = raw.trim();
    if (group.length <= 128 && group !== "." && group !== ".." && !/[\\/:]/.test(group) &&
        ![...group].some(character => character.charCodeAt(0) < 32)) return group || undefined;
  }
  throw new Error("The aligned-audio group must be a single directory name.");
}

export const primaryPathsOverride = override<MediaPathMapping>("HEARALONG_MEDIA_PATH_MAPPINGS", row => {
  const alignedAudioGroup = outputGroup(row.alignedAudioGroup);
  return { embyPath: directory(row.embyPath), containerPath: directory(row.containerPath), readable: true,
    ...(alignedAudioGroup ? { alignedAudioGroup } : {}) };
}, row => row.embyPath);

export const companionPathsOverride = override<CompanionAudioPathMapping>("HEARALONG_COMPANION_PATH_MAPPINGS", row => ({
  normalPath: directory(row.normalPath), companionPath: directory(row.companionPath), readable: true,
}), row => row.normalPath);
