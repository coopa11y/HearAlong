import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { SetupStore } from "./setup/store.js";
import { LibraryCatalog } from "./library.js";

it("rechecks only a server whose effective receipt location changed across restarts", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hearalong-receipt-revision-"));
  const file = join(dir, "library.sqlite");
  const store = new SetupStore();
  store.configuration.mediaPaths = [{ embyPath: "/movies", containerPath: "/local", readable: true }];
  store.configuration.companionAudio.sources = { embedded: true, prepared: true, separate: false };
  store.applyRuntime();
  const root = (folder: string, outputGroup: string) => ({
    normalPath: folder,
    canonicalPath: "/canonical" + folder,
    companionPath: "/other" + folder,
    companionCanonicalPath: "/alternate" + folder,
    overlayPath: "/overlay" + folder,
    outputGroup,
    mediaType: "movie",
  });
  const deploy = (...roots: ReturnType<typeof root>[]) =>
    vi.stubEnv("HEARALONG_PREPARATION_MAPPINGS", JSON.stringify(roots));
  const deps = { loadItems: async () => [], resolveCompanion: vi.fn() };
  const open = () => new LibraryCatalog(file, deps);
  deploy(root("/local", "Movies"), root("/other", "TV"));
  let catalog = open();
  try {
    await catalog.refresh();
    catalog.close();
    deploy(root("/other", "Series"), root("/local/.", "Movies"));
    catalog = open();
    expect(catalog.refreshDue(360)).toBe(false);
    catalog.close();
    deploy(root("/local", "Films"));
    catalog = open();
    expect(catalog.scanStatus().availabilityStale).toBe(true);
    expect(catalog.refreshDue(0)).toBe(false);
    expect(catalog.refreshDue(360)).toBe(true);
    await catalog.refresh();
    expect(catalog.refreshDue(360)).toBe(false);
    vi.stubEnv("HEARALONG_PREPARATION_MAPPINGS", "broken");
    expect(catalog.refreshDue(360)).toBe(true);
  } finally {
    catalog.close();
    vi.unstubAllEnvs();
    new SetupStore().applyRuntime();
    await rm(dir, { recursive: true, force: true });
  }
});
