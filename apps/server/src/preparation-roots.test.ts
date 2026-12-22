import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { preparationPolicy } from "./preparation-roots.js";
import { primaryPathsOverride } from "./path-overrides.js";
import {
  canonicalMediaPath,
  loadAlignedAudioReceipt,
  PREPARATION_ENGINE_REVISION,
  receiptPathFor,
} from "./receipts.js";

const root = {
  normalPath: "/media",
  canonicalPath: "/library",
  companionPath: "/alternate",
  companionCanonicalPath: "/alternate",
  overlayPath: "/overlay",
  outputGroup: "Media",
  mediaType: "movie",
};
const server = { containerPath: "/media", embyPath: "/library", alignedAudioGroup: "Media", readable: true };
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("deployment receipt contract", () => {
  it("checks both directions for equivalent duplicate roots and retains more specific roots", () => {
    for (const other of [
      { embyPath: "/library/", containerPath: "/second" },
      { embyPath: "/second", containerPath: "/media/." },
    ]) {
      vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([server, other]));
      expect(primaryPathsOverride()).toMatchObject({ status: "invalid", mappings: [] });
    }
    const nested = { embyPath: "/library/series/", containerPath: "/media/series", alignedAudioGroup: "TV" };
    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([server, nested]));
    const mappings = primaryPathsOverride()!.mappings;
    const tv = {
      ...root,
      normalPath: "/media/series",
      canonicalPath: "/library/series",
      companionPath: "/alternate/series",
      outputGroup: "TV",
      mediaType: "series",
    };
    vi.stubEnv("HEARALONG_PREPARATION_MAPPINGS", JSON.stringify([root, tv]));
    expect(preparationPolicy(mappings)).toEqual({ mappings: [tv, root] });
    expect(preparationPolicy([{ ...server, alignedAudioGroup: "Mismatch" }])).toEqual({ mappingError: "outputGroup" });
    expect(preparationPolicy([{ ...server, containerPath: "/unmounted" }])).toEqual({ mappingError: "normalPath" });
    expect(receiptPathFor("/media/series/A/Episode.mkv", "/prepared", mappings)).toMatch(/^\/prepared\/TV\/A\/v2-/);
    expect(canonicalMediaPath("/media/Film.mkv", [mappings[1]!])).toBeNull();
  });

  it("shares one verified receipt across two servers and a nested container alias, without cross-extension fallback", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hearalong-contract-"));
    try {
      const movies = path.join(dir, "movies");
      const output = path.join(dir, "output");
      const folder = path.join(output, "Media", "movies");
      await mkdir(folder, { recursive: true });
      await mkdir(movies);
      const source = path.join(movies, "Film.mkv");
      const canonical = "/library/movies/Film.mkv";
      const bytes = "verified fixture";
      const digest = (text: string) => createHash("sha256").update(text).digest("hex");
      await writeFile(source, bytes);
      await writeFile(path.join(folder, "ready.mka"), bytes);
      const info = await stat(source, { bigint: true });
      const ready = {
        version: 1,
        state: "ready",
        sourcePath: canonical,
        audioFile: "ready.mka",
        streamTitle: "English",
        confidence: 0.98,
        adsyncRevision: PREPARATION_ENGINE_REVISION,
        sourceSha256: digest(bytes),
        adSourceSha256: digest(bytes),
        audioSha256: digest(bytes),
        sourceSize: String(info.size),
        sourceMtimeNs: String(info.mtimeNs),
        generatedAt: new Date().toISOString(),
      };
      const current = path.join(folder, `v2-${digest(canonical)}.hearalong.json`);
      await writeFile(current, JSON.stringify(ready));
      vi.stubEnv("HEARALONG_PREPARATION_MAPPINGS", JSON.stringify([{ ...root, normalPath: dir }]));
      for (const mapping of [
        { ...server, containerPath: dir },
        { ...server, containerPath: movies, embyPath: "/films" },
      ]) {
        expect(receiptPathFor(source, output, [mapping])).toBe(current);
        expect((await loadAlignedAudioReceipt(source, output, 0.9, [mapping])).status).toBe("ready");
        expect(receiptPathFor(path.join(movies, "Film.mp4"), output, [mapping])).not.toBe(current);
      }
      await writeFile(path.join(folder, "Film.hearalong.json"), JSON.stringify(ready));
      await writeFile(current, "invalid");
      expect((await loadAlignedAudioReceipt(source, output, 0.9, [{ ...server, containerPath: dir }])).status).toBe(
        "invalid",
      );
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
