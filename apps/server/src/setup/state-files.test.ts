import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { atomicText, PublicationSyncError } from "./state-files.js";
import { SetupStore } from "./store.js";

// Keep the real filesystem operations, including rename and link. Fail just
// one synchronization point in the disposable configuration directory.
let root: string;
let failAt: "file" | "directory" | undefined;
vi.mock("node:fs/promises", async loadOriginal => {
  const fs = await loadOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    async open(...args: Parameters<typeof fs.open>) {
      const handle = await fs.open(...args);
      const filename = String(args[0]);
      if (
        (failAt === "directory" && filename === root) ||
        (failAt === "file" && filename.startsWith(root + "/") && filename.endsWith(".partial"))
      ) {
        failAt = undefined;
        handle.sync = async () => {
          throw new Error("Injected sync failure");
        };
      }
      return handle;
    },
  };
});

describe.runIf(process.platform === "linux")("Linux configuration publication", () => {
  const boot = async () => {
    const store = new SetupStore(root);
    await store.initialize({ info() {}, warn() {} });
    return store;
  };

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "hearalong-publication-"));
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", "");
  });

  afterEach(async () => {
    failAt = undefined;
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  it.each(["file", "directory"] as const)("reopens a complete generation after a %s sync fault", async point => {
    const store = await boot();
    const change = (label: string) =>
      store.update(({ configuration, secrets }) => {
        configuration.emby.serverName = label;
        secrets.embyApiKey = "fixture-" + label;
      });
    await change("old");
    const previous = store.configuration.generation;
    failAt = point;
    const published = point === "directory";
    await expect(change("new")).rejects.toThrow(published ? PublicationSyncError : /Injected sync failure/);
    expect(failAt).toBeUndefined();
    if (published) await expect(change("overwrite")).rejects.toThrow(PublicationSyncError);
    const restored = await boot();
    const expected = published ? "new" : "old";
    expect(restored.configuration.generation === previous).toBe(!published);
    expect(restored.secrets.generation).toBe(restored.configuration.generation);
    expect(restored.configuration.emby.serverName).toBe(expected);
    expect(restored.secrets.embyApiKey).toBe("fixture-" + expected);
    expect((await readdir(root)).some(name => name.endsWith(".partial"))).toBe(false);
    await restored.save();
    expect((await boot()).configuration.generation).toBe(restored.configuration.generation);
  });

  it("syncs an exclusive publication after removing its temporary link and preserves the winner", async () => {
    const filename = join(root, "marker");
    failAt = "directory";
    await expect(atomicText(filename, "first", 0o600, undefined, true)).rejects.toThrow(PublicationSyncError);
    expect((await stat(filename)).nlink).toBe(1);
    await expect(atomicText(filename, "second", 0o600, undefined, true)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(filename, "utf8")).toBe("first");
  });
});
