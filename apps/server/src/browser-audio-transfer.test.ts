import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { config } from "./config.js";
import { audioRange, openBrowserAudio } from "./browser-audio-transfer.js";

it("bounds single and suffix byte ranges", () => {
  expect(audioRange("bytes=0-99", 20)).toEqual({ start: 0, end: 19 });
  expect(audioRange("bytes=-3", 20)).toEqual({ start: 17, end: 19 });
  expect(audioRange("bytes=7-", 20)).toEqual({ start: 7, end: 19 });
  for (const value of ["bytes=20-", "bytes=-0", "bytes=7-3", "bytes=0-1,3-4"]) expect(audioRange(value, 20)).toBeNull();
});

it.skipIf(process.platform === "win32")(
  "rejects linked cache files and reads the originally verified handle",
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "hearalong-transfer-"));
    const original = config.browserAudioRoot;
    Object.defineProperty(config, "browserAudioRoot", { value: directory });
    const name = "a".repeat(64) + ".m4a";
    const entry = path.join(directory, name);
    const different = path.join(directory, "fixture");
    try {
      await writeFile(entry, "approved");
      await writeFile(different, "unrelated");
      const opened = await openBrowserAudio(name);
      try {
        await rm(entry);
        await symlink(different, entry);
        await expect(openBrowserAudio(name)).rejects.toThrow();
        expect(await opened.handle.readFile("utf8")).toBe("approved");
        expect(await readFile(different, "utf8")).toBe("unrelated");
      } finally {
        await opened.handle.close();
      }
    } finally {
      Object.defineProperty(config, "browserAudioRoot", { value: original });
      await rm(directory, { recursive: true, force: true });
    }
  },
);
