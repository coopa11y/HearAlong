import { createHash } from "node:crypto";
import path from "node:path";
import type { MediaPathMapping } from "@hearalong/shared";
import { directory, outputGroup } from "./path-overrides.js";

interface PreparationRoot {
  normalPath: string;
  canonicalPath: string;
  companionPath: string;
  companionCanonicalPath: string;
  overlayPath: string;
  outputGroup: string;
  mediaType: "movie" | "series";
}

function parseRoot(row: Record<string, unknown>): PreparationRoot {
  const group = outputGroup(row.outputGroup);
  if (!group || (row.mediaType !== "movie" && row.mediaType !== "series"))
    throw new Error("Invalid preparation mapping.");
  return {
    normalPath: directory(row.normalPath),
    canonicalPath: directory(row.canonicalPath),
    companionPath: directory(row.companionPath),
    companionCanonicalPath: directory(row.companionCanonicalPath),
    overlayPath: directory(row.overlayPath),
    outputGroup: group,
    mediaType: row.mediaType,
  };
}

let cached: { raw: string; roots: PreparationRoot[] } | undefined;

// A deployment mapping identifies a receipt, never a new readable source.
// Missing configuration preserves existing installations; invalid configuration fails closed.
function deployedRoots() {
  const raw = process.env.HEARALONG_PREPARATION_MAPPINGS;
  if (raw === undefined) return;
  if (cached?.raw === raw) return cached.roots;
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || !value.length || value.length > 128) throw new Error();
    const roots = value.map(parseRoot).sort((a, b) => b.normalPath.length - a.normalPath.length);
    for (const field of ["normalPath", "canonicalPath", "companionPath"] as const) {
      if (new Set(roots.map(row => row[field])).size !== roots.length) throw new Error();
    }
    cached = { raw, roots };
  } catch {
    cached = { raw, roots: [] };
  }
  return cached.roots;
}

const under = (file: string, root: string) => file === root || file.startsWith(root.endsWith("/") ? root : root + "/");
const overlaps = (left: string, right: string) => under(left, right) || under(right, left);

// Only roots that can change receipt lookup for this server belong in its cache key.
export function receiptRootsRevision(paths: MediaPathMapping[]) {
  const roots = deployedRoots();
  if (roots && !roots.length) return "invalid";
  return (roots ?? [])
    .filter(root => paths.some(row => overlaps(root.normalPath, row.containerPath)))
    .map(root => [root.normalPath, root.canonicalPath, root.outputGroup] as const)
    .sort(([left], [right]) => (left < right ? -1 : left === right ? 0 : 1));
}

export function preparationPolicy(paths: MediaPathMapping[]) {
  const mappings = deployedRoots();
  if (!mappings) return {};
  if (!mappings.length) return { mappingError: "configuration" };
  for (const root of mappings) {
    const matches = paths.filter(row => overlaps(row.containerPath, root.normalPath));
    if (!matches.length) return { mappingError: "normalPath" };
    if (
      matches.some(
        row =>
          row.alignedAudioGroup &&
          row.alignedAudioGroup !== root.outputGroup &&
          (row.containerPath === root.normalPath || !mappings.some(other => other.normalPath === row.containerPath)),
      )
    ) {
      return { mappingError: "outputGroup" };
    }
  }
  return { mappings };
}

function receiptRootFor(filename: string, allowed: MediaPathMapping): MediaPathMapping | null {
  const roots = deployedRoots();
  if (!roots) return allowed;
  if (!roots.length) return null;
  const root = roots.find(row => under(filename, row.normalPath));
  if (!root) return allowed;
  if (
    allowed.alignedAudioGroup &&
    allowed.alignedAudioGroup !== root.outputGroup &&
    !under(root.normalPath, allowed.containerPath)
  )
    return null;
  return {
    containerPath: root.normalPath,
    embyPath: path.posix.normalize(root.canonicalPath),
    alignedAudioGroup: root.outputGroup,
    readable: true,
  };
}

function receiptMapping(mediaPath: string, mappings: MediaPathMapping[]) {
  const filename = mediaPath.replaceAll("\\", "/");
  if (filename.split("/").includes("..")) return null;
  for (const allowed of mappings.toSorted((a, b) => b.containerPath.length - a.containerPath.length)) {
    if (!filename.startsWith(allowed.containerPath.replaceAll("\\", "/").replace(/\/$/, "") + "/")) continue;
    const mapping = receiptRootFor(filename, allowed);
    if (!mapping) return null;
    const inputRoot = `${mapping.containerPath.replaceAll("\\", "/").replace(/\/$/, "")}/`;
    const canonicalRoot = `${mapping.embyPath.replace(/\/$/, "")}/`;
    if (!filename.startsWith(inputRoot)) continue;
    const relative = filename.slice(inputRoot.length);
    const normalized = path.posix.normalize(relative);
    if (normalized === ".." || normalized.startsWith("../") || path.posix.isAbsolute(normalized)) return null;
    return { path: path.posix.join(canonicalRoot, normalized), mapping };
  }
  return null;
}

export function canonicalMediaPath(mediaPath: string, mappings: MediaPathMapping[]): string | null {
  return receiptMapping(mediaPath, mappings)?.path ?? null;
}

export function receiptPathFor(
  mediaPath: string,
  receiptRoot: string,
  mappings: MediaPathMapping[],
  legacy = false,
): string | null {
  const entry = receiptMapping(mediaPath, mappings);
  if (!entry) return null;
  const { path: canonical, mapping } = entry;
  const canonicalRoot = `${mapping.embyPath.replace(/\/$/, "")}/`;
  const group = mapping.alignedAudioGroup?.trim() || path.posix.basename(canonicalRoot);
  if (!group || group === "." || group === ".." || group.includes("/") || group.includes("\\")) return null;
  const relative = path.posix.join(group, canonical.slice(canonicalRoot.length));
  const extension = path.posix.extname(relative);
  const receiptRelative = legacy
    ? `${extension ? relative.slice(0, -extension.length) : relative}.hearalong.json`
    : path.posix.join(
        path.posix.dirname(relative),
        `v2-${createHash("sha256").update(canonical).digest("hex")}.hearalong.json`,
      );
  const paths = /^[a-z]:[/\\]/i.test(receiptRoot) ? path.win32 : path.posix;
  const target = paths.resolve(receiptRoot, receiptRelative);
  const root = paths.resolve(receiptRoot).replace(/[/\\]$/, "") + paths.sep;
  return target.startsWith(root) ? target : null;
}
