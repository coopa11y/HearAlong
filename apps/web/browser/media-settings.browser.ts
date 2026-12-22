import { expect, test } from "./fixture.js";

test("a missing profile editor leaves the connection dialog and workspace usable", async ({ page }) => {
  await page.route("**/api/setup/status*", async route => {
    const response = await route.fetch();
    const status = await response.json();
    const row = { id: "default", provider: "emby", name: "Media Lab", url: "http://emby:8096", ready: true };
    status.mediaServers = [row];
    status.draft.emby = { ...row, apiKeyConfigured: true, serverName: row.name };
    await route.fulfill({ response, json: status });
  });
  await page.route(/\/assets\/ServerSetupSections-.*\.js$/, route =>
    route.fulfill({ contentType: "text/javascript", body: 'throw new Error("Fixture module unavailable")' }),
  );
  await page.goto("/?settingsTab=emby#settings");
  const manage = page.getByRole("button", { name: "Manage Media Lab (Emby)" });
  await manage.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Manage Media Lab (Emby)" });
  await expect(dialog.getByText(/Profiles and folders couldn’t load/)).toBeVisible();
  await dialog.getByRole("button", { name: "Connection", exact: true }).press("Enter");
  await dialog.getByLabel("API key", { exact: true }).fill("synthetic");
  await dialog.getByRole("button", { name: "Reload HearAlong" }).press("Enter");
  await page.getByRole("button", { name: "Keep editing" }).press("Enter");
  await expect(dialog.getByRole("button", { name: "Reload HearAlong" })).toBeFocused();
  await expect(dialog.getByLabel("API key", { exact: true })).toHaveValue("synthetic");
  await dialog.getByRole("button", { name: "Done" }).press("Enter");
  await page.getByRole("button", { name: "Discard changes" }).press("Enter");
  await expect(manage).toBeFocused();
  await page.getByRole("button", { name: "Close settings" }).press("Enter");
  await expect(page.getByRole("button", { name: "Join companion audio" })).toBeVisible();
});
