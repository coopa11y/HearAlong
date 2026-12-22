import { test, expect } from "./fixture.js";

for (const width of [1280, 390]) {
  test(`leaving Library protects unsaved and pending edits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const fixture = await (await page.request.get("/api/setup/status")).json();
    fixture.draft.library.refreshIntervalMinutes = 360;
    let finish!: () => void;
    const held = new Promise<void>(resolve => {
      finish = resolve;
    });
    await page.route("**/api/setup/status", route => route.fulfill({ json: fixture }));
    await page.route("**/api/setup/library", async route => {
      await held;
      fixture.draft.library.refreshIntervalMinutes = 60;
      await route.fulfill({ json: fixture });
    });
    await page.goto("/?settingsTab=library#settings");
    const schedule = page.getByLabel("Automatic refresh");
    const close = page.getByRole("button", { name: "Close settings" });
    await schedule.selectOption("60");
    await close.click();
    await page.getByRole("button", { name: "Keep editing" }).click();
    await expect(close).toBeFocused();
    await expect(schedule).toHaveValue("60");
    try {
      await page.getByRole("button", { name: "Save changes", exact: true }).click();
      await close.click();
      await expect(page.getByRole("dialog", { name: "Save in progress" })).toBeVisible();
      await page.keyboard.press("Escape");
    } finally {
      finish();
    }
    await expect(page.getByText("Refresh schedule saved for all servers.")).toBeVisible();
    await close.click();
    await expect(schedule).toHaveCount(0);
    await page.goBack();
    await expect(schedule).toHaveValue("60");
    await schedule.selectOption("1440");
    await page.goForward();
    await page.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(schedule).toHaveCount(0);
  });
}

test("Library keeps a newer draft while saving and resets to the actual acknowledgement", async ({ page }) => {
  const fixture = await (await page.request.get("/api/setup/status")).json();
  const requests: number[] = [];
  let release!: () => void;
  const delayed = new Promise<void>(resolve => {
    release = resolve;
  });
  await page.route("**/api/setup/status", route => route.fulfill({ json: fixture }));
  await page.route("**/api/setup/library", async route => {
    const { refreshIntervalMinutes } = route.request().postDataJSON();
    requests.push(refreshIntervalMinutes);
    await delayed;
    fixture.draft.library.refreshIntervalMinutes = refreshIntervalMinutes;
    await route.fulfill({ json: fixture });
  });
  await page.goto("/?settingsTab=library#settings");
  const schedule = page.getByLabel("Automatic refresh");
  await schedule.selectOption("60");
  const save = page.getByRole("button", { name: "Save changes", exact: true });
  await save.click();
  try {
    await expect(save).toHaveAttribute("aria-busy", "true");
    await expect.poll(() => requests).toEqual([60]);
    await save.press("Enter");
    await schedule.selectOption("1440");
  } finally {
    release();
  }
  await expect(page.getByText("Newer edits are not saved.")).toBeVisible();
  await expect(page.getByText("Refresh schedule saved for all servers.")).toHaveCount(0);
  await expect(schedule).toHaveValue("1440");
  await page.getByRole("button", { name: "Reset changes to the library refresh schedule" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reset changes" }).click();
  await expect(schedule).toHaveValue("60");
  await page.reload();
  await expect(schedule).toHaveValue("60");
  expect(requests).toEqual([60]);
});

test("resizing replaces settings navigation, not the focused editor", async ({ page }) => {
  const desktop = { width: 1024, height: 768 };
  const phone = { width: 390, height: 844 };
  await page.setViewportSize(desktop);
  await page.goto("/?settingsTab=library#settings");
  const schedule = page.getByLabel("Automatic refresh");
  await schedule.selectOption("1440");
  await schedule.focus();
  await page.setViewportSize(phone);
  await expect(page.getByRole("combobox", { name: "Settings section", exact: true })).toBeVisible();
  await expect(schedule).toBeFocused();
  await page.setViewportSize(desktop);
  await expect(page.getByRole("tab", { name: "Library" })).toBeVisible();
  await expect(schedule).toBeFocused();
  await expect(schedule).toHaveValue("1440");
});

test("adding a path focuses the new field and deleting a row keeps the other folders and focus", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?settingsTab=companion-audio#settings");
  await page.getByRole("checkbox", { name: "Separate files I manage" }).check();
  const add = page.getByRole("button", { name: "Add another path pair" });
  const folders = page.getByLabel("Primary library folder inside HearAlong");
  await folders.first().fill("/one");
  for (const name of ["/two", "/three"]) {
    await add.click();
    await expect(folders.last()).toBeFocused();
    await folders.last().fill(name);
  }
  await page.getByRole("button", { name: "Remove path pair 2" }).press("Enter");
  await expect(add).toBeFocused();
  await expect(folders).toHaveCount(2);
  await expect(folders.first()).toHaveValue("/one");
  await expect(folders.last()).toHaveValue("/three");
  await page.getByRole("button", { name: "Remove path pair 1" }).click();
  await expect(add).toBeFocused();
  await expect(folders).toHaveCount(1);
  await expect(folders.first()).toHaveValue("/three");
  await expect(page.getByRole("button", { name: /Remove path pair/ })).toHaveCount(0);
});

test("fast tab changes land on the selected panel and keep account columns aligned", async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto("/?settingsTab=library#settings");
  await expect(page.getByRole("tab", { name: "Library" })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  const tab = page.getByRole("tab", { name: "Users and access", selected: true });
  await expect(tab).toBeFocused();
  const panel = page.getByRole("tabpanel", { name: "Users and access" });
  await expect(panel).toBeVisible();
  const rows = panel.getByRole("listitem");
  await expect(rows.first()).toBeVisible();
  const columns = await rows.evaluateAll(items =>
    items.map(row =>
      Array.from(row.children)
        .slice(0, 4)
        .map(field => Math.round(field.getBoundingClientRect().left)),
    ),
  );
  expect(columns.length).toBeGreaterThan(1);
  for (const row of columns) expect(row).toEqual(columns[0]);
  await page.keyboard.press("Tab");
  await expect(panel.getByRole("button", { name: "Add account" })).toBeFocused();
});
