import type { Page } from "@playwright/test";
import { test, expect, checkScreen, verifyField } from "./fixture.js";

const endpoint = "/api/setup/search-schedule";
const inventory = "/api/setup/companion-inventory";

async function signInAsNonOwner(page: Page, role: "admin" | "listener") {
  await page.route(
    url => url.pathname === "/api/setup/status",
    async route => {
      const response = await route.fetch();
      await route.fulfill({
        json: {
          ...(await response.json()),
          account: {
            id: "fixture-" + role,
            username: "Fixture " + role,
            role,
            owner: false,
            canBrowse: role === "admin",
          },
        },
      });
    },
  );
}

test("a listener opening administrative links never loads scheduled searches", async ({ page }) => {
  const calls: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === endpoint) calls.push(request.method());
  });
  await signInAsNonOwner(page, "listener");
  for (const path of ["/#activity", "/?settingsTab=plugins#settings"]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: "Account and settings" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Scheduled searches" })).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "Enable scheduled searches" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Manage Arr Automation" })).toHaveCount(0);
  }
  expect(calls).toEqual([]);
});

test("a non-owner administrator can save a schedule without loading plugin management", async ({ page }) => {
  await signInAsNonOwner(page, "admin");
  const previous = await (await page.request.get(endpoint)).json();
  const pluginCalls: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/setup/plugins") || path === "/api/setup/arr-connections") pluginCalls.push(path);
  });
  try {
    await page.goto("/#activity");
    await expect(page.getByText(/Configure them in Admin settings > Plugins > Scheduled searches/)).toBeVisible();
    await page.goto("/?settingsTab=plugins#settings");
    await checkScreen(page, /HearAlong/i);
    await expect(page.getByRole("tab", { name: "Plugins" })).toBeFocused();
    await expect(page.getByRole("heading", { name: "Scheduled searches" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Manage Arr Automation" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Refresh plugin status" })).toHaveCount(0);
    const enabled = page.getByRole("checkbox", { name: "Enable scheduled searches" });
    await enabled.press("Space");
    const episodes = page.getByRole("checkbox", { name: "Companion Sonarr episodes" });
    await episodes.press("Space");
    const interval = page.getByRole("spinbutton", { name: "Hours between runs" });
    await interval.fill("12");
    await page.getByRole("tab", { name: "Library" }).press("Enter");
    await page.getByRole("tab", { name: "Plugins" }).press("Enter");
    await expect(interval).toHaveValue("12");
    const save = page.getByRole("button", { name: "Save scheduled searches" });
    const safeguards = page.getByRole("button", { name: "Download safeguards" });
    const minimum = page.getByRole("spinbutton", { name: "Minimum free space (GB)" });
    await safeguards.press("Enter");
    await minimum.fill("");
    await safeguards.press("Space");
    await expect(minimum).toBeHidden();
    await expect(safeguards).toHaveAccessibleDescription(/enter a whole number from 1 to 100000/);
    await save.press("Enter");
    await expect(safeguards).toHaveAttribute("aria-expanded", "true");
    await expect(minimum).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await minimum.fill("75");
    await safeguards.press("Space");
    await expect(safeguards).toHaveAccessibleDescription(/At least 75 GB free/);
    await save.press("Enter");
    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.getByRole("button", { name: "Confirm scheduled searches" }).press("Enter");
    await expect(page.getByText(/^Scheduled searches saved/)).toBeVisible();
    await expect(save).toBeFocused();
    await page.setViewportSize({ width: 320, height: 568 });
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Settings section", exact: true })).toHaveValue("plugins");
    await expect(enabled).toBeChecked();
    await expect(episodes).toBeChecked();
    await expect(interval).toHaveValue("12");
    await expect(safeguards).toHaveAttribute("aria-expanded", "false");
    await expect(safeguards).toHaveAccessibleDescription(/At least 75 GB free/);
    await safeguards.press("Enter");
    await expect(minimum).toHaveValue("75");
    await checkScreen(page, /HearAlong/i);
    expect(pluginCalls).toEqual([]);
  } finally {
    const { revision, approval } = await (await page.request.get(endpoint)).json();
    const data = { revision, options: previous.options, ...(previous.options.enabled ? { approval } : {}) };
    expect((await page.request.put(endpoint, { data })).ok()).toBe(true);
  }
});

test("scheduled searches are explicit, keyboard accessible and independent of read-only inventory", async ({
  page,
}) => {
  const saved = await (await page.request.get(endpoint)).json();
  const existing = await (await page.request.get(inventory)).json();
  const writes: string[] = [];
  page.on("request", request => {
    if (new URL(request.url()).pathname === endpoint && request.method() !== "GET") {
      writes.push(request.postDataJSON().action ?? "save");
    }
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  try {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/?settingsTab=plugins#settings");
    await button("Manage Arr Automation").press("Enter");
    await button("Read-only companion inventory").press("Enter");
    await page.getByRole("checkbox", { name: "Monitor ongoing" }).check();
    await button("Save inventory options").press("Enter");
    await expect(page.getByText("Inventory options saved. No searches were started.")).toBeVisible();
    await button("Scheduled searches").press("Enter");
    const enabled = page.getByRole("checkbox", { name: "Enable scheduled searches" });
    await expect(enabled).not.toBeChecked();
    await enabled.press("Space");
    const movies = page.getByRole("checkbox", { name: "Companion Radarr movies" });
    const save = button("Save scheduled searches");
    await expect(save).toBeDisabled();
    await movies.press("Space");
    const interval = page.getByRole("spinbutton", { name: "Hours between runs" });
    await interval.fill("12");
    await button("Reset changes to scheduled searches").press("Enter");
    await page
      .getByRole("dialog", { name: /Reset changes/ })
      .getByRole("button", { name: "Reset changes" })
      .press("Enter");
    await expect(enabled).not.toBeChecked();
    await enabled.press("Space");
    await movies.press("Space");
    await page.getByRole("checkbox", { name: "Companion Sonarr episodes" }).press("Space");
    await expect(interval).toHaveValue("6");
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await verifyField(page, ".search-schedule input[type=number]");
      await expect(page.locator(".search-schedule")).toBeVisible();
      expect(await page.locator(".search-schedule").evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await save.press("Enter");
    await expect(button("Cancel")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(save).toBeFocused();
    expect(writes).toEqual([]);
    await save.press("Enter");
    await button("Confirm scheduled searches").press("Enter");
    await expect(page.getByText(/^Scheduled searches saved/)).toBeVisible();
    await expect(save).toBeFocused();
    await button("Done").press("Enter");

    await page.goto("/#activity");
    const preview = button("Preview next run");
    await preview.press("Enter");
    const details = page.getByRole("dialog", { name: "Preview next run" });
    await expect(details).toContainText("Prairie Signal");
    await expect(details).toContainText("Example series S01E03");
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    expect(writes).toEqual(["save"]);
    await button("Pause searches").press("Enter");
    await expect(button("Resume searches")).toBeFocused();
    await page.reload();
    const run = button("Run now");
    await expect(run).toBeDisabled();
    await preview.press("Enter");
    await expect(details).toContainText("Prairie Signal");
    await expect(details).toContainText("Example series S01E03");
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    await expect(run).toBeDisabled();
    expect(writes).toEqual(["save", "pause"]);
    await button("Resume searches").press("Enter");
    await expect(button("Pause searches")).toBeFocused();
    await button("Refresh search schedule").press("Enter");
    await expect(run).toBeEnabled();
    await run.press("Enter");
    await expect(button("Cancel")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(run).toBeFocused();
    expect(writes).toEqual(["save", "pause", "resume"]);
    await run.press("Enter");
    await button("Confirm run").press("Enter");
    await expect(page.getByText(/^One run requested/)).toBeVisible();
    await expect(run).toBeFocused();
    await run.press("Enter");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(writes).toEqual(["save", "pause", "resume", "run"]);
  } finally {
    const { revision } = await (await page.request.get(endpoint)).json();
    await page.request.put(endpoint, { data: { revision, options: saved.options } });
    await page.request.put(inventory, { data: existing.options });
  }
});
