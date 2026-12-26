import { test, expect, checkScreen } from "./fixture.js";
import { fixture } from "./playbackFixture.js";

test("Browse can retry a partial catalog without losing the joined player", async ({ page }) => {
  await fixture(page, () => {});
  await page.getByRole("button", { name: "Join companion audio" }).press("Enter");
  const audio = page.locator("audio").first();
  await expect(audio).toHaveJSProperty("paused", false);
  let broken = true;
  await page.route(
    url => url.pathname === "/api/library" && url.searchParams.get("limit") === "100",
    async route => {
      const data = await (await route.fetch()).json();
      if (broken) delete data.contentTypes;
      await route.fulfill({ json: data });
    },
  );
  await page.getByRole("link", { name: "Browse" }).press("Enter");
  await expect(page.getByRole("alert")).toContainText("Incomplete library data");
  await checkScreen(page, /Browse/);
  await expect(audio).toHaveJSProperty("paused", false);
  broken = false;
  await page.getByRole("button", { name: "Retry search" }).press("Enter");
  await expect(page.locator(".media-card").first()).toBeAttached();
  await expect(page.getByRole("button", { name: "Retry search" })).toHaveCount(0);
  await page.getByRole("link", { name: "Return to Now Playing" }).press("Enter");
  await expect(audio).toHaveJSProperty("paused", false);
  await page.getByRole("button", { name: "Stop headphone audio" }).press("Enter");
});
