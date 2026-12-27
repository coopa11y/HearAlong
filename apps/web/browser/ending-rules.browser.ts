import type { PluginSettings } from "@hearalong/shared";
import { checkScreen, expect, test, verifyField } from "./fixture.js";

for (const [width, scheme] of [
  [1280, "light"],
  [320, "dark"],
] as const) {
  test(`find and save a healthy title on a later ending page at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.route("**/api/setup/plugins", async route => {
      const settings: PluginSettings = await (await route.fetch()).json();
      const preparation = settings.plugins.find(plugin => plugin.capability === "preparation");
      if (!preparation) throw new Error("Missing preparation fixture.");
      await route.fulfill({ json: { ...settings, plugins: [{ ...preparation, enabled: true }] } });
    });
    const open = async () => {
      await page.goto("/?settingsTab=plugins#settings");
      await checkScreen(page, /HearAlong/i);
      await page.getByRole("button", { name: "Manage Companion Preparation" }).press("Enter");
      await page.getByRole("button", { name: "Advanced ending rules" }).press("Space");
    };
    await open();
    const next = page.getByRole("button", { name: "Next titles" });
    await next.press("Space");
    await expect(page.getByText("Page 2. 5 titles on this page.")).toBeVisible();
    await expect(next).toBeFocused();
    const search = page.getByLabel("Search prepared titles");
    await verifyField(page, 'dialog input[type="search"]');
    await search.fill("No matches");
    await expect(page.getByText(/No matching titles/)).toBeVisible();
    await expect(search).toBeFocused();
    const title = width === 320 ? "Ready film 27" : "Ready film 28";
    await search.fill(title);
    await expect(page.getByText("Page 1. 1 title on this page.")).toBeVisible();
    await expect(page.getByLabel("Media title").locator("option:checked")).toHaveText(title);
    await expect(search).toBeFocused();
    await search.press("Tab");
    await expect(page.getByLabel("Media title")).toBeFocused();
    const edit = page.getByRole("button", { name: "Edit title ending rule" });
    await edit.press("Enter");
    const editor = page.getByRole("dialog", { name: "Edit ending rule for " + title });
    await editor.getByLabel("Title ending check").selectOption("strict");
    await editor.getByRole("button", { name: "Save ending rule" }).press("Enter");
    await expect(editor.getByText("Ending rule saved for this title.")).toBeVisible();
    await editor.getByRole("button", { name: "Done" }).press("Enter");
    await expect(edit).toBeFocused();
    await expect(search).toHaveValue(title);
    await expect(page.getByText("Title override: Verify the full runtime.")).toBeVisible();
    await expect(page.locator("dialog[open]")).toHaveCount(1);
    expect(await page.locator("dialog[open]").evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
    await page.reload();
    await page.getByRole("button", { name: "Manage Companion Preparation" }).press("Enter");
    await page.getByRole("button", { name: "Advanced ending rules" }).press("Space");
    await search.fill(title);
    await expect(page.getByText("Title override: Verify the full runtime.")).toBeVisible();
  });
}
