import { createHash } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { PlaybackDenied } from "./playback-denied.js";

/** Opaque file identity shared by probing and both delivery caches. */
export async function mediaGeneration(filename: string) {
  const resolved = await realpath(filename);
  if (resolved !== filename) throw new Error("The media path changed before probing.");
  const info = await stat(resolved, { bigint: true });
  if (!info.isFile()) throw new Error("Media metadata requires a regular file.");
  const fingerprint = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  return createHash("sha256")
    .update(JSON.stringify([filename, fingerprint]))
    .digest("hex");
}

export function changedAudio() {
  return new PlaybackDenied(409, "The companion audio file changed. Rejoin the current session.");
}

export async function verifyMediaGeneration(filename: string, expected: string): Promise<void> {
  if ((await mediaGeneration(filename).catch(() => null)) !== expected) throw changedAudio();
}
