import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import revisions from "../../../packages/shared/src/preparation-engine-revisions.json" with { type: "json" };
import parity from "../../../test/fixtures/prepared-receipt-cases.json" with { type: "json" };
import {
  PREPARATION_ENGINE_REVISION,
  canonicalMediaPath,
  loadAlignedAudioReceipt,
  receiptPathFor,
  validateReceipt,
} from "./receipts.js";

const hash = "a".repeat(64);
const mappings = [
  { embyPath: "/library", containerPath: "/media", readable: true },
  { embyPath: "/library", containerPath: "/media-ad", readable: true },
];
const readyReceipt = {
  version: 1,
  state: "ready",
  sourcePath: "/mnt/Movies/Animals (2026)/Animals.mkv",
  audioFile: "Animals.ad.mka",
  streamTitle: "English Audio Description",
  confidence: 0.9831,
  adsyncRevision: PREPARATION_ENGINE_REVISION,
  sourceSha256: hash,
  adSourceSha256: hash,
  audioSha256: hash,
  generatedAt: "2026-11-22T19:08:43.000Z",
} as const;

describe("aligned-audio receipts", () => {
  it("keeps the producer, controller and consumer revision pins in agreement", () => {
    const dockerfile = readFileSync(new URL("../../../ops/preparation/Dockerfile", import.meta.url), "utf8");
    const pin = readFileSync(new URL("../../../ops/preparation/engine-revision.txt", import.meta.url), "utf8").trim();
    const controller = readFileSync(new URL("../../../ops/preparation/Controller.Dockerfile", import.meta.url), "utf8");
    expect(pin).toBe(PREPARATION_ENGINE_REVISION);
    expect(dockerfile).toContain("COPY ops/preparation/engine-revision.txt");
    expect(controller).toContain("COPY ops/preparation/engine-revision.txt");
  });
  it("maps normal and overlay paths to the same canonical source", () => {
    expect(canonicalMediaPath("/media/Animals (2026)/Animals.mkv", mappings)).toBe(
      "/library/Animals (2026)/Animals.mkv",
    );
    expect(canonicalMediaPath("/media-ad/Animals (2026)/Animals.mkv", mappings)).toBe(
      "/library/Animals (2026)/Animals.mkv",
    );
  });

  it("uses a deterministic receipt path without trusting media extensions", () => {
    const key = createHash("sha256").update("/library/Lioness/Season 03/Episode 01.mkv").digest("hex");
    expect(receiptPathFor("/media/Lioness/Season 03/Episode 01.mkv", "/aligned", mappings)).toBe(
      `/aligned/library/Lioness/Season 03/v2-${key}.hearalong.json`,
    );
  });

  it("uses the ADSync output group when it differs from the Emby root name", () => {
    const grouped = [
      { embyPath: "/mnt/TV_Shows", containerPath: "/media/tv", alignedAudioGroup: "TV Shows", readable: true },
    ];
    expect(receiptPathFor("/media/tv/Lioness/Season 3/Episode 01.mkv", "/aligned", grouped, true)).toBe(
      "/aligned/TV Shows/Lioness/Season 3/Episode 01.hearalong.json",
    );
  });

  it("rejects an unsafe ADSync output group", () => {
    const grouped = [
      { embyPath: "/library", containerPath: "/media", alignedAudioGroup: "../secrets", readable: true },
    ];
    expect(receiptPathFor("/media/Lioness/Episode 01.mkv", "/aligned", grouped)).toBeNull();
  });

  it("rejects traversal from either a media path or an audio filename", () => {
    expect(receiptPathFor("/media/../../appdata/secret", "/aligned", mappings)).toBeNull();
    expect(validateReceipt({ ...readyReceipt, audioFile: "../../secret" }, readyReceipt.sourcePath, 0.9)).toBeNull();
    expect(validateReceipt({ ...readyReceipt, audioFile: ".." }, readyReceipt.sourcePath, 0.9)).toBeNull();
  });

  it("accepts a complete high-confidence ready receipt", () => {
    expect(validateReceipt(readyReceipt, readyReceipt.sourcePath, 0.9)).toEqual(readyReceipt);
  });

  it("rejects low confidence, mismatched sources and incomplete hashes", () => {
    expect(validateReceipt({ ...readyReceipt, confidence: 0.75 }, readyReceipt.sourcePath, 0.9)).toBeNull();
    expect(validateReceipt(readyReceipt, "/mnt/Movies/Other.mkv", 0.9)).toBeNull();
    expect(validateReceipt({ ...readyReceipt, audioSha256: "abc" }, readyReceipt.sourcePath, 0.9)).toBeNull();
    expect(
      validateReceipt({ ...readyReceipt, adsyncRevision: "b".repeat(40) }, readyReceipt.sourcePath, 0.9),
    ).toBeNull();
  });

  it.each(parity.cases)("agrees with the worker for $name audio", async fixture => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hearalong-receipt-parity-"));
    try {
      const source = path.join(dir, "movie.mkv");
      const root = path.join(dir, "aligned");
      const artifact = path.join(root, "library", "ready.mka");
      const metadata = path.join(root, "library", "movie.hearalong.json");
      const rules = [{ embyPath: "/library", containerPath: dir, readable: true }];
      await mkdir(path.dirname(artifact), { recursive: true });
      await writeFile(source, parity.primaryBytes);
      await writeFile(artifact, fixture.damaged ? parity.corruptAudioBytes : parity.audioBytes);
      const info = await stat(source, { bigint: true });
      const adsyncRevision =
        fixture.revision === "current"
          ? PREPARATION_ENGINE_REVISION
          : fixture.revision === "legacy"
            ? revisions.legacy[0]
            : "1".repeat(40);
      await writeFile(
        metadata,
        JSON.stringify({
          ...readyReceipt,
          sourcePath: "/library/movie.mkv",
          audioFile: "ready.mka",
          adsyncRevision,
          generatedAt: new Date(Date.now() + 10_000).toISOString(),
          ...(fixture.statFields ? { sourceSize: String(info.size), sourceMtimeNs: String(info.mtimeNs) } : {}),
          audioSha256: createHash("sha256").update(parity.audioBytes).digest("hex"),
        }),
      );
      expect((await loadAlignedAudioReceipt(source, root, 0.9, rules)).status).toBe(
        fixture.ready ? "ready" : "invalid",
      );
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  it("rechecks bytes and the primary file generation before adopting prepared audio", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hearalong-receipt-"));
    try {
      const source = path.join(dir, "movie.mkv");
      const root = path.join(dir, "aligned");
      const artifact = path.join(root, "library", "ready.mka");
      const metadata = path.join(root, "library", "movie.hearalong.json");
      const rules = [{ embyPath: "/library", containerPath: dir, readable: true }];
      await mkdir(path.dirname(artifact), { recursive: true });
      await writeFile(source, "original primary");
      await writeFile(artifact, "verified audio");
      const info = await stat(source, { bigint: true });
      await writeFile(
        metadata,
        JSON.stringify({
          ...readyReceipt,
          sourcePath: "/library/movie.mkv",
          audioFile: "ready.mka",
          sourceSize: String(info.size),
          sourceMtimeNs: String(info.mtimeNs),
          audioSha256: createHash("sha256").update("verified audio").digest("hex"),
        }),
      );
      const load = () => loadAlignedAudioReceipt(source, root, 0.9, rules);
      expect((await load()).status).toBe("ready");
      await writeFile(artifact, "tampered audio");
      expect(await load()).toMatchObject({ status: "invalid", reason: expect.stringContaining("integrity") });
      await writeFile(artifact, "verified audio");
      await writeFile(source, "new primary of a different length");
      expect(await load()).toMatchObject({ status: "invalid", reason: expect.stringContaining("generation") });
      if (process.platform !== "win32") {
        await rm(metadata);
        await symlink(source, metadata);
        expect((await load()).status).toBe("invalid");
      }
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });
});
