import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import contract from "../../../../test/fixtures/worker-protocol.v1.json" with { type: "json" };
import { PREPARATION_ENGINE_REVISION, validateReceipt } from "../receipts.js";
import { readEndingSettings } from "./ending-rules.js";
import { pendingIssueIds, queueAudioPreparationRetry } from "./preparation-control.js";
import {
  audioPreparationRetryOutcome,
  audioPreparationStatus,
  hasPreparationIssue,
  issueId,
} from "./preparation-status.js";
import { SetupStore } from "./store.js";

const source = contract.receipt.sourcePath;
const id = issueId(source);
const request = { ...contract.request, issueId: id };
const roots: string[] = [];

async function workspace() {
  const root = await mkdtemp(path.join(tmpdir(), "hearalong-worker-contract-"));
  roots.push(root);
  const state = path.join(root, "remediation.json");
  const retry = path.join(root, `retry-${id}.json`);
  vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", state);
  vi.stubEnv("HEARALONG_PREPARATION_CONTROL_PATH", root);
  vi.stubEnv("HEARALONG_ENDING_POLICY_PATH", path.join(root, "endings.json"));
  const writeStatus = (fields: Record<string, unknown>) =>
    writeFile(state, JSON.stringify({ ...contract.status, lastCycle: Math.floor(Date.now() / 1000), ...fields }));
  return { store: new SetupStore(root), writeStatus, retry };
}

afterEach(async () => {
  vi.unstubAllEnvs();
  while (roots.length) await rm(roots.pop()!, { recursive: true, force: true });
});

describe("preparation worker and playback contract", () => {
  it("agrees with the worker on receipt metadata and versions", () => {
    const receipt = {
      ...contract.receipt,
      adsyncRevision: PREPARATION_ENGINE_REVISION,
      sourceSha256: "a".repeat(64),
      audioSha256: "b".repeat(64),
      adSourceSha256: "c".repeat(64),
    };
    for (const example of contract.receiptCases) {
      const value = validateReceipt({ ...receipt, ...example.patch }, source, 0.9);
      expect(value !== null, example.name).toBe(example.accepted);
    }
    for (const version of contract.unsupportedVersions)
      expect(validateReceipt({ ...receipt, version }, source, 0.9)).toBeNull();
  });

  it("understands v1 and pre-version status without leaking new fields or submitting the same retry twice", async () => {
    const { store, writeStatus, retry } = await workspace();
    await writeStatus({});
    await writeFile(retry, JSON.stringify(request));
    const result = await audioPreparationStatus(store);
    expect(result).toMatchObject({ available: true, ready: 3, reviewRequired: 1, queued: 1 });
    expect(JSON.stringify(result)).not.toContain("private");
    await expect(queueAudioPreparationRetry(id)).resolves.toBe(request.revision);
    await expect(audioPreparationRetryOutcome(request.revision)).resolves.toBe("needs-review");
    await writeStatus({ schemaVersion: undefined });
    await writeFile(retry, JSON.stringify({ action: "retry", issueId: id }));
    await expect(pendingIssueIds()).resolves.toEqual(new Set([id]));
    await expect(hasPreparationIssue(id)).resolves.toBe(true);
  });

  it("never trusts an unsupported checkpoint for retries, counts or title selection", async () => {
    const { store, writeStatus } = await workspace();
    for (const schemaVersion of contract.unsupportedVersions) {
      await writeStatus({ schemaVersion });
      const result = await audioPreparationStatus(store);
      expect(result).toMatchObject({ available: false, ready: 0, issues: [] });
      expect(result.message).toContain("Run matching app and worker versions");
      await expect(audioPreparationRetryOutcome(request.revision)).resolves.toBe("unavailable");
      await expect(hasPreparationIssue(id)).rejects.toThrow(/worker status/);
      await expect(readEndingSettings()).rejects.toThrow(/Unsupported preparation status version/);
    }
    for (const fields of contract.malformedSections) {
      await writeStatus(fields);
      await expect(audioPreparationStatus(store)).resolves.toMatchObject({ available: false });
    }
  });

  it("keeps unknown retry envelopes on disk without executing or replacing them", async () => {
    const { retry } = await workspace();
    const invalid: Record<string, unknown>[] = contract.unsupportedVersions.map(version => ({ version }));
    invalid.push({ issueId: [id] }, { revision: [request.revision] });
    for (const fields of invalid) {
      const original = JSON.stringify({ ...request, ...fields });
      await writeFile(retry, original);
      await expect(pendingIssueIds()).resolves.toEqual(new Set());
      await expect(queueAudioPreparationRetry(id)).rejects.toThrow(/no file was overwritten/);
      await expect(readFile(retry, "utf8")).resolves.toBe(original);
    }
  });

  it("does not report stale, clock-skewed, unhealthy or unknown retry results as success", async () => {
    const { writeStatus } = await workspace();
    for (const fields of [
      { lastCycle: 0 },
      { lastCycle: Date.now() / 1000 + 120 },
      { healthError: "policy-permissions" },
      { retryOutcomes: { [request.revision]: "future-result" } },
    ]) {
      await writeStatus(fields);
      await expect(audioPreparationRetryOutcome(request.revision)).resolves.toBe("unavailable");
    }
  });
});
