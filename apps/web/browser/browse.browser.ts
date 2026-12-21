import { test, expect } from "./fixture.js";

test("a listener can land on grouped search results without admin controls or duplicate names", async ({ page }) => {
  await page.route(url => url.pathname === "/api/setup/status", async route => {
    const response = await route.fetch();
    const status = await response.json();
    await route.fulfill({ json: { ...status, account: {
      id: "reader", username: "Reader", role: "listener", owner: false, canBrowse: true,
    } } });
  });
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
