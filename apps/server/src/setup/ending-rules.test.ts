import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { issueId } from "./preparation-status.js";
import { readEndingSettings, saveEndingRule } from "./ending-rules.js";

it("saves both rule types without replacing other titles or exposing paths", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "hearalong-ending-rules-"));
  const state = path.join(directory, "state.json");
  const first = "/media/First Movie/First Movie.mkv";
  const second = "/media/Second Movie/Second Movie.mkv";
  vi.stubEnv("HEARALONG_ENDING_POLICY_PATH", path.join(directory, "endings.json"));
  vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", state);
  try {
    await writeFile(state, JSON.stringify({ records: { [first]: {}, [second]: {} } }));
    await Promise.all([
      saveEndingRule(issueId(first), { mode: "percentage", value: 92 }),
      saveEndingRule(issueId(second), { mode: "timestamp", value: 6160 }),
    ]);
    await expect(
      saveEndingRule(issueId(first), { mode: "strict" }, () => {
        throw new Error("Authorization changed");
      }),
    ).rejects.toThrow("Authorization changed");
    const rules = JSON.parse(await readFile(path.join(directory, "endings.json"), "utf8"));
    expect(rules).toEqual({ [first]: 92, [second]: { seconds: 6160 } });
    expect((await readEndingSettings()).defaultPercentage).toBeNull();
    expect((await readEndingSettings()).titles).toEqual([
      { id: issueId(first), title: "First Movie", rule: { mode: "percentage", value: 92 } },
      { id: issueId(second), title: "Second Movie", rule: { mode: "timestamp", value: 6160 } },
    ]);
    await expect(saveEndingRule(issueId(first), { mode: "percentage", value: 75 })).rejects.toThrow();
    await expect(saveEndingRule(issueId("/media/unknown.mkv"), null)).rejects.toThrow();
    await Promise.all([
      saveEndingRule("default", { mode: "percentage", value: 92 }),
      saveEndingRule(issueId(first), { mode: "strict" }),
    ]);
    expect(await readEndingSettings()).toMatchObject({
      defaultPercentage: 92,
      titles: [{ rule: { mode: "strict" } }, { rule: { mode: "timestamp", value: 6160 } }],
    });
    await expect(saveEndingRule("default", { mode: "timestamp", value: 100 })).rejects.toThrow();
    await saveEndingRule(issueId(first), null);
    expect((await readEndingSettings()).titles[0]?.rule).toBeNull();
    await saveEndingRule("default", null);
    expect((await readEndingSettings()).defaultPercentage).toBeNull();
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
