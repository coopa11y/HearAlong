import { test, expect, checkScreen } from "./fixture.js";

test("account edits survive navigation and Back until explicitly discarded", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto("/");
  await page.getByRole("button", { name: "Account and settings" }).press("Enter");
  await page.getByRole("link", { name: "My account" }).press("Enter");
  const track = page.getByRole("combobox", { name: "Preferred companion track type" });
  await track.selectOption("standard");
  await page.getByRole("link", { name: "Browse" }).press("Enter");
  const keep = page.getByRole("button", { name: "Keep editing" });
  await keep.press("Enter");
  await expect(track).toHaveValue("standard");
  await checkScreen(page, /My account/);
  const guarded = await page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));
  expect(guarded).toBe(true);
  await page.goBack();
  await expect(keep).toBeVisible();
  await page.getByRole("button", { name: "Discard changes" }).press("Enter");
  await expect(page.getByRole("button", { name: "Join companion audio" })).toBeVisible();
});

test("a pending preference save cannot be discarded", async ({ page }) => {
  await page.goto("/#account");
  let release!: () => void;
  const pending = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/api/preferences/playback*", async route => {
    if (route.request().method() !== "POST") return route.continue();
    await pending;
    await route.fulfill({ json: route.request().postDataJSON() });
  });
  await page.getByRole("combobox", { name: "Preferred companion track type" }).selectOption("standard");
  await page.getByRole("button", { name: "Save playback preferences" }).press("Enter");
  try {
    await page.getByRole("link", { name: "Browse" }).press("Enter");
    await expect(page.getByRole("dialog", { name: "Save in progress" })).toBeVisible();
    await page.getByRole("button", { name: "Return to editing" }).press("Enter");
  } finally {
    release();
  }
  await expect(page.locator("[data-settings-draft]")).toHaveCount(0);
  await page.getByRole("link", { name: "Browse" }).press("Enter");
  await expect(page.getByRole("heading", { name: "Browse your library" })).toBeVisible();
});
