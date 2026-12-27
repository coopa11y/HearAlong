import { test, expect, checkScreen, verifyField } from "./fixture.js";

for (const [width, height] of [
  [320, 568],
  [390, 844],
  [800, 460],
  [1280, 900],
] as const) {
  test("primary controls fit at " + width, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const join = page.getByRole("button", { name: "Join companion audio" });
    await expect(join).toBeInViewport({ ratio: 1 });
    await checkScreen(page, /Now playing/);
    await page.route(
      url => url.pathname === "/api/session",
      async route => {
        const response = await route.fetch();
        await route.fulfill({
          json: { ...(await response.json()), deviceName: "DownstairsLivingRoomTelevision".repeat(3) },
        });
      },
    );
    await page.reload();
    await expect(page.locator(".device-label")).toContainText("Downstairs");
    await expect(join).toBeVisible();
    for (const size of [150, 200]) {
      await page.evaluate(percent => {
        document.documentElement.style.fontSize = percent + "%";
      }, size);
      const brand = await page.locator(".product-brand").boundingBox();
      const tools = await page.locator(".product-utilities").boundingBox();
      expect(brand!.y + brand!.height <= tools!.y || brand!.x + brand!.width <= tools!.x).toBe(true);
      await checkScreen(page, /Now playing/);
    }
    await page.goto("/#activity");
    await expect(page.getByText("Ready companions")).toBeVisible();
    await checkScreen(page, /Server activity/);
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test(colorScheme + " controls and appearance across surfaces", async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto("/#browse");
    await checkScreen(page, /Browse/);
    await verifyField(page, ".library-search input");
    await page.getByRole("button", { name: "Account and settings" }).click();
    const override = colorScheme === "light" ? "dark" : "light";
    await page.getByLabel("Appearance on this device").selectOption(override);
    for (const path of ["/docs/index.html", "/pwa-diagnostics.html", "/"]) {
      await page.goto(path);
      await expect(page.locator("html")).toHaveCSS("color-scheme", override);
      if (path.startsWith("/docs/")) await verifyField(page, "#doc-search");
    }
    await page.getByRole("button", { name: "Account and settings" }).click();
    await page.getByLabel("Appearance on this device").selectOption("system");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "system");
  });
}

test("series keyboard focus stays inside the visible group in forced colors", async ({ page }) => {
  await page.emulateMedia({ forcedColors: "active" });
  await page.goto("/#browse");
  const summary = page.locator(".series-group summary").first();
  await summary.focus();
  await summary.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(summary).toBeFocused();
  await expect(summary).toHaveCSS("outline-style", "solid");
  expect(await summary.evaluate(el => parseFloat(getComputedStyle(el).outlineOffset))).toBeLessThanOrEqual(-2);
});

test("the settings shortcut remembers each administrator separately on a shared browser", async ({ page }) => {
  const status = await (await page.request.get("/api/setup/status")).json();
  let id = "first";
  await page.route("**/api/setup/status", route =>
    route.fulfill({
      json: { ...status, account: { ...status.account, id } },
    }),
  );
  await page.goto("/?settingsTab=library#settings");
  await expect(page.getByLabel("Automatic refresh")).toBeVisible();
  for (const [admin, tab] of [
    ["second", "emby"],
    ["first", "library"],
  ] as const) {
    id = admin;
    await page.goto("/?visit=" + admin);
    await page.getByRole("button", { name: "Account and settings" }).click();
    const settings = page.getByRole("link", { name: "Admin settings" });
    await expect(settings).toHaveAttribute("href", new RegExp("settingsTab=" + tab));
    await settings.press("Enter");
    await expect(page).toHaveURL(new RegExp("settingsTab=" + tab));
  }
});
