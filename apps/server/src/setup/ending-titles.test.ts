import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { PREPARATION_ENGINE_REVISION } from "../receipts.js";
import { readEndingSettings, saveEndingRule } from "./ending-rules.js";
import { issueId } from "./preparation-status.js";

const roots: string[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ending-index-")));
  roots.push(root);
  const output = join(root, "output");
  const state = join(root, "state.json");
  const index = join(root, "ending-titles.sqlite");
  vi.stubEnv("HEARALONG_ENDING_POLICY_PATH", join(root, "endings.json"));
  vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", state);
  vi.stubEnv("HEARALONG_PREPARATION_MAPPINGS", undefined);
  vi.stubEnv("ALIGNED_AUDIO_ROOT", output);
  const db = new DatabaseSync(index);
  try {
    db.exec(`
      CREATE TABLE snapshot(revision TEXT);
      INSERT INTO snapshot VALUES ('current');
      CREATE TABLE titles(id TEXT PRIMARY KEY, source TEXT NOT NULL, term TEXT NOT NULL);
      CREATE INDEX title_order ON titles(term, id);
    `);
    const insert = db.prepare("INSERT INTO titles VALUES (?,?,?)");
    for (let n = 1; n <= 60; ++n) {
      const term = "Film " + String(n).padStart(2, "0");
      const source = "/library/" + term + ".mkv";
      insert.run(issueId(source), source, term.toLowerCase());
    }
  } finally {
    db.close();
  }
  const records = { "/library/Film 01.mkv": {}, "/library/Review.mkv": {} };
  await writeFile(
    state,
    JSON.stringify({ records, readySignatures: {}, readyCount: 60, endingTitles: { revision: "current" } }),
  );
  return { root, output, state, index };
}

it("merges review and healthy titles without duplication or path exposure and pages the result", async () => {
  await fixture();
  const first = await readEndingSettings();
  expect(first.indexUnavailable).toBe(false);
  expect(first.more).toBe(true);
  expect(first.titles).toHaveLength(25);
  expect(first.titles[24]?.title).toBe("Film 25");
  const last = await readEndingSettings({ filter: "", offset: 50 });
  expect(last.more).toBe(false);
  expect(last.titles).toHaveLength(11);
  expect(last.titles.at(-1)?.title).toBe("Review");
  expect(JSON.stringify(last)).not.toContain("/library");
  expect((await readEndingSettings({ filter: "film.59", offset: 0 })).titles).toEqual([
    { title: "Film 59", id: issueId("/library/Film 59.mkv"), rule: null },
  ]);
  expect((await readEndingSettings({ filter: "missing", offset: 0 })).titles).toHaveLength(0);
});

it("checks the actual prepared track before saving a previously unconfigured title after compaction", async () => {
  const { root, output } = await fixture();
  const paths = [{ embyPath: "/library", containerPath: root, readable: true }];
  const source = "/library/Film 59.mkv";
  const id = issueId(source);
  const folder = join(output, "library");
  const media = join(root, "Film 59.mkv");
  const artifact = join(folder, "verified.mka");
  await mkdir(folder, { recursive: true });
  await writeFile(media, "primary");
  const info = await stat(media, { bigint: true });
  const receipt = {
    version: 1,
    state: "ready",
    adsyncRevision: PREPARATION_ENGINE_REVISION,
    sourcePath: source,
    streamTitle: "Alternate audio",
    confidence: 1,
    audioFile: "verified.mka",
    generatedAt: new Date().toISOString(),
    sourceSize: String(info.size),
    sourceMtimeNs: String(info.mtimeNs),
    adSourceSha256: "a".repeat(64),
    sourceSha256: "b".repeat(64),
    audioSha256: createHash("sha256").update("audio").digest("hex"),
  };
  await writeFile(join(folder, "Film 59.hearalong.json"), JSON.stringify(receipt));
  await writeFile(artifact, "damaged");
  const rule = { mode: "percentage", value: 92 };
  await expect(saveEndingRule(id, rule, undefined, paths)).rejects.toThrow(/no longer verified/);
  await writeFile(artifact, "audio");
  await expect(saveEndingRule(id, rule)).rejects.toThrow(/no longer verified/);
  await saveEndingRule(id, rule, undefined, paths);
  expect((await readEndingSettings({ filter: "Film 59", offset: 0 })).titles).toEqual([{ id, title: "Film 59", rule }]);
});

it("does not trust mismatched or missing indexes and retains saved and legacy entries", async () => {
  const { state, index } = await fixture();
  await saveEndingRule(issueId("/library/Review.mkv"), { mode: "strict" });
  await writeFile(
    state,
    JSON.stringify({ endingTitles: { revision: "replaced" }, readySignatures: { "/old.mkv": "old" } }),
  );
  const settings = await readEndingSettings();
  expect(settings.indexUnavailable).toBe(true);
  expect(settings.titles.map(title => title.title)).toEqual(["Review"]);
  await rm(index);
  expect(await readEndingSettings()).toEqual(settings);
  await writeFile(state, JSON.stringify({ readyCount: 1, readySignatures: { "/old.mkv": "old" } }));
  expect((await readEndingSettings()).titles.map(title => title.title)).toEqual(["old", "Review"]);
});
