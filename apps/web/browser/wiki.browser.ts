import { test, expect, checkScreen } from "./fixture.js";

test("Wiki jumps to a heading, restores the query privately, and searches from articles", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/docs/index.html");
  await checkScreen(page, /HearAlong documentation/);
  const search = page.getByLabel("Search documentation");
  await search.fill("delay headphones");
  await search.press("Enter");
  await expect(page.locator("#results-heading")).toBeFocused();
  expect(page.url()).not.toContain("q=");
  await page.locator("#results-list a").first().click();
  await expect(page.locator("#adjust-headphone-timing")).toBeFocused();
  await page.getByRole("link", { name: "Back to results" }).click();
  await expect(search).toHaveValue("delay headphones");
  await expect(page.locator("#results-heading")).toBeFocused();
  await page.locator("#results-list a").first().click();
  await search.fill("audio descriptons");
  await search.press("Enter");
  await expect(page.locator("#results-heading")).toBeFocused();
  await expect(page.locator("#results-list a").first()).toHaveAttribute(
    "href",
    /#play-audio-description-through-headphones$/,
  );
  expect(page.url()).not.toContain("descriptons");
});

test("no-script Wiki still has navigable topics and no leaking form", async ({ browser, baseURL }) => {
  if (!baseURL) throw new Error("Missing fixture URL");
  const page = await browser.newPage({ javaScriptEnabled: false, baseURL });
  try {
    await page.goto("/docs/index.html");
    await expect(page.locator(".doc-search")).toBeHidden();
    await page.locator(".topic-group a").first().click();
    await expect(page.locator(".reader h1")).toBeVisible();
  } finally {
    await page.close();
  }
});

test("the appearance preference survives blocked storage for this document", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, "localStorage", {
      get() {
        throw new DOMException("Blocked", "SecurityError");
      },
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "Account and settings" }).click();
  await page.getByLabel("Appearance on this device").selectOption("dark");
  await expect(page.locator("html")).toHaveCSS("color-scheme", "dark");
});

test("a removed activity target cannot trigger refresh on another server", async ({ page }) => {
  await page.goto("/?activityServer=retired&activitySection=library#activity");
  await expect(page.locator("#activity-unavailable")).toBeFocused();
  await expect(page.getByRole("button", { name: /Refresh now for/ })).toHaveCount(0);
  await expect(page.getByText("This installation", { exact: true })).toBeVisible();
  await page.locator(".notice li a").first().click();
  await expect(page.locator("#activity-library")).toBeFocused();
  await expect(page.getByRole("button", { name: /Refresh now for/ })).toBeVisible();
});
