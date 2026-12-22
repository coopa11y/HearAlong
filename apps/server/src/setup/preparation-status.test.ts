import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  audioPreparationRetryOutcome,
  audioPreparationStatus,
  hasPreparationIssue,
  issueId,
  queueAudioPreparationRetry,
} from "./preparation-status.js";
import { SetupStore } from "./store.js";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

describe("companion preparation status", () => {
  it("distinguishes storage limits and mapping conflicts without exposing private worker values", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-storage-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);
    const store = new SetupStore(root);
    const storage = { usedBytes: 99, limitBytes: 100, freeBytes: 4000, reserveBytes: 500, blocked: "byte-limit" };
    const current = { readyCount: 1, lastCycle: Date.now() / 1000, storage: { ...storage, path: "/private" } };
    await writeFile(filename, JSON.stringify({ ...current, mappingError: "/private" }));
    const result = await audioPreparationStatus(store);
    expect(result).toMatchObject({
      ready: 1,
      storage,
      message: expect.stringContaining("HEARALONG_ALIGNED_AUDIO_MAX_BYTES"),
    });
    expect(JSON.stringify(result)).not.toContain("/private");
    await writeFile(filename, JSON.stringify({ ...current, mappingError: "outputGroup" }));
    expect((await audioPreparationStatus(store)).message).toContain("outputGroup");
  });

  it("distinguishes copies across pages and refreshes remote retries without a new alert", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-pages-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);
    vi.stubEnv("HEARALONG_PREPARATION_CONTROL_PATH", root);
    const store = new SetupStore(root);
    const records = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`/fixture/${i}.mkv`, {}]));
    records["/one/Movie.mkv"] = {};
    records["/two/Movie.mkv"] = {};
    await writeFile(filename, JSON.stringify({ records }));
    const first = await audioPreparationStatus(store);
    expect(first.issues.at(-1)?.title).toBe("Movie (copy 1)");
    await queueAudioPreparationRetry(issueId("/two/Movie.mkv"));
    const second = await audioPreparationStatus(store, 25);
    expect(second.issues[0]).toMatchObject({ title: "Movie (copy 2)", actionPending: true });
    expect(second.issueRevision).toBe(first.issueRevision);
    expect(second.queueRevision).not.toBe(first.queueRevision);
  });
  it("uses the recovered ready count rather than the active pair signatures", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-ready-count-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);
    const store = new SetupStore(root);
    for (const readyCount of [0, 100]) {
      await writeFile(filename, JSON.stringify({ readyCount, readySignatures: { ignored: "old-pair" } }));
      await expect(audioPreparationStatus(store)).resolves.toMatchObject({ ready: readyCount });
    }
  });
  it("summarizes ready and review records without exposing paths", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-preparation-status-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    await writeFile(
      filename,
      JSON.stringify({
        lastCycle: 1_795_000_000,
        readySignatures: { one: "signature", two: "signature" },
        records: {
          "/media/Movie.One.2026.mkv": { attempts: 1, reason: "Timing confidence was too low." },
          "/media/Show.S01E02.mkv": { attempts: 2, lastError: "search failed" },
        },
      }),
    );
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);
    const store = new SetupStore(root);
    store.configuration.companionAudio.pathMappings = [
      { normalPath: "/media", companionPath: "/media-ad", readable: true },
    ];

    await expect(audioPreparationStatus(store)).resolves.toMatchObject({
      available: true,
      configuredPairs: 1,
      ready: 2,
      reviewRequired: 2,
      errors: 1,
      issues: [
        expect.objectContaining({
          title: "Movie One 2026",
          attempts: 1,
          reason: expect.stringContaining("could not verify"),
        }),
        expect.objectContaining({
          title: "Show S01E02",
          error: true,
          reason: expect.stringContaining("private worker logs"),
        }),
      ],
    });
  });

  it("queues a privacy-safe retry command for the managed worker", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-preparation-control-"));
    roots.push(root);
    vi.stubEnv("HEARALONG_PREPARATION_CONTROL_PATH", root);
    const id = "a".repeat(64);

    const reject = () => {
      throw new Error("Authorization changed");
    };
    await expect(queueAudioPreparationRetry(id, reject)).rejects.toThrow("Authorization changed");
    expect(await readdir(root)).toEqual([]);
    const revision = await queueAudioPreparationRetry(id);
    await expect(queueAudioPreparationRetry(id, reject)).rejects.toThrow("Authorization changed");
    await expect(queueAudioPreparationRetry(id)).resolves.toBe(revision);

    const files = await readdir(root);
    expect(files).toHaveLength(1);
    await expect(readFile(path.join(root, files[0]!), "utf8").then(JSON.parse)).resolves.toMatchObject({
      action: "retry",
      issueId: id,
      revision,
    });
  });

  it("reports explicit retry results independently of the capped review list", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-retry-outcome-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);
    const revision = "e7e23391-35df-4e63-8455-307f70e6a2fe";
    await expect(audioPreparationRetryOutcome(revision)).resolves.toBe("unavailable");
    const records = Object.fromEntries(Array.from({ length: 251 }, (_, i) => [`/fixture/${i}.mkv`, {}]));
    for (const value of [undefined, "needs-review", "verified", "source-unavailable"] as const) {
      await writeFile(
        filename,
        JSON.stringify({ records, lastCycle: Math.floor(Date.now() / 1000), retryOutcomes: { [revision]: value } }),
      );
      await expect(audioPreparationRetryOutcome(revision)).resolves.toBe(value ?? "queued");
    }
  });

  it("bounds the worker summary and refuses a queue at capacity", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-adsync-bounded-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    vi.stubEnv("HEARALONG_PREPARATION_CONTROL_PATH", root);
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);
    const records = Object.fromEntries(Array.from({ length: 5020 }, (_, index) => [`/fixture/${index}.mkv`, {}]));
    records["/fixture/5019.mkv"] = { issueCode: "missing-input" };
    records["/fixture/5018.mkv"] = { issueCode: "invalid-audio" };
    await writeFile(filename, JSON.stringify({ records }));
    const status = await audioPreparationStatus(new SetupStore(root));
    expect(status.reviewRequired).toBe(5020);
    expect(status.issues).toHaveLength(25);
    const last = await audioPreparationStatus(new SetupStore(root), 5000);
    expect(last.issues).toHaveLength(20);
    expect(last.issueRevision).toBe(status.issueRevision);
    expect(last.issues[18]).toMatchObject({ retryable: true, reason: expect.stringContaining("failed verification") });
    expect(last.issues[19]).toMatchObject({ retryable: false });
    await expect(hasPreparationIssue(issueId("/fixture/5019.mkv"))).resolves.toBe(false);
    await expect(hasPreparationIssue(issueId("/fixture/279.mkv"))).resolves.toBe(true);
    await writeFile(filename, Buffer.alloc(8 * 1024 * 1024 + 1));
    await expect(audioPreparationStatus(new SetupStore(root))).resolves.toMatchObject({ available: false, issues: [] });
    await Promise.all(
      Array.from({ length: 256 }, (_, index) => {
        const id = index.toString(16).padStart(64, "0");
        return writeFile(path.join(root, `retry-${id}.json`), JSON.stringify({ action: "retry", issueId: id }));
      }),
    );
    await expect(queueAudioPreparationRetry("f".repeat(64))).rejects.toThrow(/queue is full/);
  });

  it("does not ask for review while automatic repair still has safe options", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-adsync-repairing-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    await writeFile(
      filename,
      JSON.stringify({
        records: {
          "/media/repairing.mkv": { state: "waiting-companion", reviewRequired: false, attempts: 1 },
          "/media/exhausted.mkv": { state: "review-required", reviewRequired: true, attempts: 3 },
        },
      }),
    );
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);

    const status = await audioPreparationStatus(new SetupStore(root));

    expect(status.reviewRequired).toBe(1);
    expect(status.issues[0]?.title).toBe("exhausted");
  });

  it("uses friendly titles and distinguishes duplicate episode records", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "hearalong-adsync-titles-"));
    roots.push(root);
    const filename = path.join(root, "remediation.json");
    await writeFile(
      filename,
      JSON.stringify({
        records: {
          "/mnt/Movies/Prairie Signal (2026)/Prairie Signal (2026) [WEBDL-1080p]-GROUP.mkv": {},
          "/mnt/TV/Shoresy/Season 5/Shoresy (2022) - S05E05 - Total Buy-In [DSNP][WEBDL-1080p].mkv": {},
          "/mnt/TV/Shoresy/Season 5/Shoresy - S05E05 - Total Buy-In WEBRip-1080p.mkv": {},
        },
      }),
    );
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", filename);

    const status = await audioPreparationStatus(new SetupStore(root));

    expect(status.issues.map(item => item.title)).toEqual([
      "Prairie Signal (2026)",
      "Shoresy S05E05: Total Buy-In (copy 1)",
      "Shoresy S05E05: Total Buy-In (copy 2)",
    ]);
  });
});
