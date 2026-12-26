import { expect, it, vi } from "vitest";
import { LibraryCatalog } from "./library.js";
import { libraryBudget, readLibraryPages } from "./library-pages.js";

it.each(["items", "bytes"])("keeps a usable catalog after exceeding the %s limit", async limit => {
  const items = [{ Id: "good", Name: "Existing", Path: "/fixture.mkv", Type: "Movie" }];
  const loadItems = vi.fn(async () => items);
  const catalog = new LibraryCatalog(":memory:", { loadItems, resolveCompanion: vi.fn() });
  try {
    await catalog.refresh(true);
    const previous = catalog.query({ primaryLanguage: "*" });
    expect(previous.total).toBe(1);
    loadItems.mockImplementationOnce(async () => {
      const budget = libraryBudget();
      if (limit === "bytes") budget.bytes = 96 * 1024 * 1024;
      await readLibraryPages({
        budget,
        limit: 1,
        read: async () => ({ offset: 0, total: limit === "items" ? 100_001 : 1, rows: items }),
        accept: () => {
          throw new Error("Over-budget rows reached staging");
        },
      });
      return [];
    });
    await expect(catalog.refresh(true)).rejects.toThrow(/exceeds/);
    expect(catalog.scanStatus().failureLimit).toBe(limit);
    expect(catalog.query({ primaryLanguage: "*" }).items).toEqual(previous.items);
    await catalog.refresh(true);
    expect(catalog.scanStatus().failureLimit).toBeUndefined();
  } finally {
    catalog.close();
  }
});
