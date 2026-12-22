import type { LibraryResponse } from "@hearalong/shared";
import { test, expect, checkScreen } from "./fixture.js";

test("a listener can land on grouped search results without admin controls or duplicate names", async ({ page }) => {
  await page.route(
    url => url.pathname === "/api/setup/status",
    async route => {
      const response = await route.fetch();
      const status = await response.json();
      await route.fulfill({
        json: {
          ...status,
          account: {
            id: "reader",
            username: "Reader",
            role: "listener",
            owner: false,
            canBrowse: true,
          },
        },
      });
    },
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/#browse");
  const search = page.getByRole("combobox", { name: "Search library" });
  await search.fill("Cedar");
  await search.press("Enter");
  const results = page.getByRole("heading", { name: "Library results" });
  await expect(results).toBeFocused();
  await expect(results).toHaveAccessibleDescription("3 titles");
  await expect(page.getByRole("region", { name: "Library results" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Refresh library", includeHidden: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Server activity" })).toHaveCount(0);
  const group = page.locator(".series-group > summary").first();
  await group.press("Enter");
  await expect(page.locator(".series-group[open] .media-card")).toHaveCount(3);
});

test("episode cards reflow without clipping long names or losing keyboard access to tracks", async ({ page }) => {
  const title = "AlongTheContinentalDivide".repeat(3);
  const commentary = "DirectorsCommentary".repeat(4);
  await page.route(
    url => url.pathname === "/api/library",
    async route => {
      const library: LibraryResponse = await (await route.fetch()).json();
      for (const item of library.items) {
        if (item.seriesName !== "Cedar Valley" || item.seasonNumber !== 1) continue;
        item.title = title;
        for (const track of item.companionTracks) {
          if (!track.audioDescription) track.label = commentary;
        }
      }
      await route.fulfill({ json: library });
    },
  );
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/#browse");
  const group = page.locator(".series-group").filter({ hasText: "Cedar Valley" });
  await group.locator(":scope > summary").press("Enter");
  const cards = group.locator(".season-group").first().getByRole("article");
  await expect(cards).toHaveCount(2);
  const tracks = cards.first().locator("summary");
  await page.keyboard.press("Tab");
  await expect(tracks).toBeFocused();
  await expect(tracks).toHaveAccessibleName(`All companion tracks (2) Cedar Valley · S01E01 · ${title}`);
  await page.keyboard.press("Enter");
  const label = cards.first().getByText(commentary, { exact: true });
  for (const [width, height] of [
    [320, 568],
    [1280, 900],
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(tracks).toBeFocused();
    await expect(label).toBeVisible();
    const rows = await cards.evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
    expect(new Set(rows).size).toBe(width === 320 ? 2 : 1);
    for (const text of [cards.first().getByRole("heading"), label]) {
      expect(
        await text.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight),
      ).toBe(true);
    }
    await checkScreen(page, /Browse/);
  }
  await page.keyboard.press("Space");
  await expect(label).toBeHidden();
  await page.keyboard.press("Tab");
  const next = cards.last().locator("summary");
  await expect(next).toBeFocused();
  await expect(next).toHaveAccessibleName(`All companion tracks (2) Cedar Valley · S01E02 · ${title}`);
});
