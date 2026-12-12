import { realpath, stat } from "node:fs/promises";
import { LRUCache } from "lru-cache";
import { MediaBusyError } from "./work-limit.js";

async function generation(filename: string) {
  const resolved = await realpath(filename);
  if (resolved !== filename) throw new Error("The media path changed before probing.");
  const info = await stat(resolved, { bigint: true });
  if (!info.isFile()) throw new Error("Media metadata requires a regular file.");
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

/** Cache metadata only. Callers still verify the provider, receipt and confined path. */
export class ProbeMetadataCache<T> {
  private readonly recent: LRUCache<string, { value: T }>;
  private readonly pending = new Map<string, Promise<T>>();

  constructor(max = 128, ttl = 120_000, clock?: { now(): number }) {
    this.recent = new LRUCache({ max, ttl, ...(clock ? { perf: clock, ttlResolution: 0 } : {}) });
  }

  async read(filename: string, probeConfiguration: string, readProbe: () => Promise<T>): Promise<T> {
    const initial = await generation(filename);
    const key = JSON.stringify([filename, initial, probeConfiguration]);
    const cached = this.recent.get(key);
    if (cached) return cached.value;
    const existing = this.pending.get(key);
    if (existing) return existing;
    if (this.pending.size >= 64) throw new MediaBusyError();
    const result = Promise.resolve().then(readProbe).then(async value => {
      if (await generation(filename) !== initial) throw new Error("The media changed during the metadata probe.");
      this.recent.set(key, { value });
      return value;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, result);
    return result;
  }
}
