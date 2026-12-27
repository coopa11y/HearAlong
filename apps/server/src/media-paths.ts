import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

export function root(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function safePathUnder(root: string, relativePath: string): string | null {
  const target = path.posix.join(root, relativePath);
  return target.startsWith(root) ? target : null;
}

export function localMediaPath(mediaPath: string, mappings = config.mediaPathMappings): string | null {
  const [entry, next] = mappings
    .filter(mapping => mediaPath.startsWith(root(mapping.embyPath)))
    .sort((left, right) => root(right.embyPath).length - root(left.embyPath).length);
  if (entry && next && root(entry.embyPath) === root(next.embyPath)) return null;
  if (entry) return safePathUnder(root(entry.containerPath), mediaPath.slice(root(entry.embyPath).length));
  // Existing deployments may report a path already shared by both containers.
  return mappings.some(mapping => mediaPath.startsWith(root(mapping.containerPath))) ? mediaPath : null;
}

export function overlayPathFor(normalPath: string, mappings = config.companionPathMappings): string | null {
  let source = "";
  let target = "";
  let conflicting = false;
  for (const mapping of mappings) {
    const normalRoot = root(path.posix.normalize(mapping.normalPath));
    if (!normalPath.startsWith(normalRoot)) continue;
    const destination = root(path.posix.normalize(mapping.companionPath));
    if (normalRoot.length > source.length) {
      source = normalRoot;
      target = destination;
      conflicting = false;
    } else if (normalRoot === source && target !== destination) conflicting = true;
  }
  return source && !conflicting ? safePathUnder(target, normalPath.slice(source.length)) : null;
}

export async function readableCandidate(
  paths: string[],
  allowedRoots: string[],
  inaccessible = () => {},
): Promise<string | undefined> {
  for (const candidate of paths) {
    try {
      const target = await realpath(candidate);
      if (allowedRoots.some(directory => target.startsWith(directory)) && (await stat(target)).isFile()) return target;
      inaccessible();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") inaccessible();
    }
  }
}
