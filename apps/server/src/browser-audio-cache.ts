import { lstat, mkdir, opendir, rm, statfs, unlink, utimes } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

const GiB = 1024 ** 3;
const cacheName = /^[a-f0-9]{64}\.m4a$/;
const stageName = /^\.stage-[\w-]{6}$/;
const staleStageMs = 20 * 60_000;
const pinned = new Map<string, number>();
const limit = (env: string, fallback: number) => {
  const value = Number(process.env[env]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
};
const budget = () => limit("HEARALONG_AUDIO_CACHE_BYTES", 4 * GiB);
export const browserAudioOutputLimit = () => Math.min(Math.floor(budget() / 4), GiB / 2);

export async function verifyBrowserAudioRoot(): Promise<void> {
  await mkdir(config.browserAudioRoot, { recursive: true, mode: 0o700 });
  const root = await lstat(config.browserAudioRoot);
  if (!root.isDirectory() || (process.getuid && (root.uid !== process.getuid() || root.mode & 0o022))) {
    throw new Error("Browser audio needs an application-owned directory that is not writable by others.");
  }
}

export async function clearAbandonedBrowserAudio(): Promise<void> {
  await verifyBrowserAudioRoot();
  for await (const entry of await opendir(config.browserAudioRoot)) {
    if (!entry.isDirectory() || !stageName.test(entry.name)) continue;
    const directory = path.join(config.browserAudioRoot, entry.name);
    const info = await lstat(directory);
    if (
      info.isDirectory() &&
      Date.now() - info.mtimeMs > staleStageMs &&
      (!process.getuid || info.uid === process.getuid())
    ) {
      await rm(directory, { recursive: true, force: true });
    }
  }
}

export async function browserAudioInfo(name: string, touch = false) {
  if (!cacheName.test(name)) return null;
  const filename = path.join(config.browserAudioRoot, name);
  const info = await lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!info?.isFile() || info.nlink !== 1 || info.size <= 0 || (process.getuid && info.uid !== process.getuid()))
    return null;
  if (touch) {
    const now = new Date();
    await utimes(filename, now, now);
  }
  return info;
}

export function pinBrowserAudio(name: string): () => void {
  pinned.set(name, (pinned.get(name) ?? 0) + 1);
  return () => {
    const remaining = (pinned.get(name) ?? 1) - 1;
    if (remaining) pinned.set(name, remaining);
    else pinned.delete(name);
  };
}

export async function makeBrowserAudioSpace(requestBytes: number, alreadyWritten = false): Promise<void> {
  const root = config.browserAudioRoot;
  const entries = [];
  let stored = 0;
  for await (const entry of await opendir(root)) {
    if (entry.isDirectory() && stageName.test(entry.name)) {
      const temporary = await lstat(path.join(root, entry.name, "audio.m4a")).catch(() => null);
      if (temporary?.isFile()) stored += temporary.size;
      continue;
    }
    if (!entry.isFile() || !cacheName.test(entry.name)) continue;
    const info = await browserAudioInfo(entry.name);
    if (!info) continue;
    entries.push({ name: entry.name, size: info.size, time: info.mtimeMs });
    stored += info.size;
    if (entries.length > 16_384) throw new Error("Browser audio cache has too many entries.");
  }
  const freeFloor = limit("HEARALONG_AUDIO_MIN_FREE_BYTES", 256 * 1024 ** 2) + (alreadyWritten ? 0 : requestBytes);
  const filesystem = await statfs(root);
  let free = filesystem.bavail * filesystem.bsize;
  for (const entry of entries.sort((a, b) => a.time - b.time)) {
    if (stored + requestBytes <= budget() && free >= freeFloor) break;
    if (pinned.has(entry.name)) continue;
    try {
      await unlink(path.join(root, entry.name));
      stored -= entry.size;
      free += entry.size;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  if (stored + requestBytes > budget() || free < freeFloor)
    throw new Error("Not enough private browser audio cache space.");
}
