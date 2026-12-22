import { expect, test } from "./fixture.js";

test("Now playing starts without tools for other pages and stays within its script budget", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Join companion audio" })).toBeVisible();
  const scripts = await page.evaluate(() =>
    (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
      .filter(entry => new URL(entry.name).pathname.endsWith(".js"))
      .map(entry => ({ name: new URL(entry.name).pathname, bytes: entry.decodedBodySize })),
  );
  expect(scripts.map(script => script.name).join(" ")).not.toMatch(
    /AdminSettings|BrowsePage|AccountPage|ServerActivity|hls\.light/,
  );
  const total = scripts.reduce((sum, script) => sum + script.bytes, 0);
  // Count all startup scripts, including module preloads, not just the largest chunk.
  expect(total).toBeGreaterThan(0);
  expect(total).toBeLessThan(375_000);
});

test("focus waits for the destination, including a direct link to an activity section", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Browse" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Browse your library" })).toBeFocused();
  await page.getByRole("button", { name: "Account and settings" }).press("Enter");
  await page.getByRole("link", { name: "My account" }).press("Enter");
  await expect(page.getByRole("heading", { name: "My account" })).toBeFocused();
  await page.goBack();
  await expect(page.getByRole("button", { name: "Account and settings" })).toBeFocused();
  await page.goto("/?activitySection=library#activity");
  await expect(page.locator("#activity-library")).toBeFocused();
});

test("going back while a page loads restores focus and cancels its focus request", async ({ page }) => {
  const request = page.waitForRequest(/\/assets\/BrowsePage-.*\.js$/);
  await page.route(/\/assets\/BrowsePage-.*\.js$/, async route => {
    await page.waitForURL(url => !url.hash);
    await route.continue();
  });
  await page.goto("/");
  await page.getByRole("link", { name: "Browse" }).press("Enter");
  await request;
  await expect(page.locator(".startup-state .working-label")).toHaveText("Loading Browse…");
  const loaded = page.waitForResponse(/\/assets\/BrowsePage-.*\.js$/);
  await page.goBack();
  await loaded;
  await expect(page.locator("#now-playing-content h1")).toBeFocused();
});

test("an unavailable page offers recovery without automatically reloading the player", async ({ page }) => {
  await page.route(/\/assets\/AdminSettings-.*\.js$/, route =>
    route.fulfill({ contentType: "text/javascript", body: 'throw new Error("Fixture module unavailable")' }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Account and settings" }).press("Enter");
  await page.getByRole("link", { name: "Admin settings" }).press("Enter");
  await expect(page.getByRole("heading", { name: /couldn’t load/ })).toBeFocused();
  await expect(page.getByRole("button", { name: "Reload HearAlong" })).toBeVisible();
  await page.getByRole("button", { name: "Return to Now Playing" }).press("Enter");
  await expect(page.getByRole("button", { name: "Join companion audio" })).toBeVisible();
  await page.unrouteAll();
  await page.goto("/?settingsTab=plugins#settings");
  await expect(page.getByRole("tab", { name: "Plugins" })).toBeFocused();
});
