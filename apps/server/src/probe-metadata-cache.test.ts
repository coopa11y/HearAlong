import { mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { ProbeMetadataCache } from "./probe-metadata-cache.js";
import { MediaBusyError } from "./work-limit.js";

it("probes one file generation once for simultaneous and warm reads; retries a busy decoder and invalidates replacements", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "hearalong-probe-cache-"));
  try {
    const filename = path.join(await realpath(scratch), "synthetic");
    await writeFile(filename, "media-generation-one");
    const cache = new ProbeMetadataCache<number>();
    const decoder = vi.fn(async () => 4);
    expect(await Promise.all(Array.from({ length: 6 }, () => cache.read(filename, "profile-a", decoder)))).toEqual([
      4, 4, 4, 4, 4, 4,
    ]);
    await cache.read(filename, "profile-a", decoder);
    expect(decoder).toHaveBeenCalledTimes(1);
    const replacement = filename + ".new";
    await writeFile(replacement, "media-generation-two");
    await rename(replacement, filename);
    decoder.mockRejectedValueOnce(new MediaBusyError()).mockResolvedValueOnce(7);
    await expect(cache.read(filename, "profile-a", decoder)).rejects.toBeInstanceOf(MediaBusyError);
    expect(await cache.read(filename, "profile-a", decoder)).toBe(7);
    await cache.read(filename, "profile-b", decoder);
    expect(decoder).toHaveBeenCalledTimes(4);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

it("evicts least recently used metadata and does not extend the lifetime of warm entries", async () => {
  const scratch = await mkdtemp(path.join(tmpdir(), "hearalong-probe-lru-"));
  try {
    const filename = path.join(await realpath(scratch), "synthetic");
    await writeFile(filename, "media");
    const decoder = vi.fn(async () => 4);
    const cache = new ProbeMetadataCache<number>(2);
    for (const profile of ["a", "b", "a", "c", "a", "b"]) await cache.read(filename, profile, decoder);
    expect(decoder).toHaveBeenCalledTimes(4);
    let now = 100;
    const short = new ProbeMetadataCache<number>(2, 5, { now: () => now });
    await short.read(filename, "a", decoder);
    now = 104;
    await short.read(filename, "a", decoder);
    expect(decoder).toHaveBeenCalledTimes(5);
    now = 106;
    await short.read(filename, "a", decoder);
    expect(decoder).toHaveBeenCalledTimes(6);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
