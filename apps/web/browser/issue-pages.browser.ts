import { test, expect, verifyField } from "./fixture.js";

for (const colorScheme of ["dark", "light"] as const) {
  test("large preparation queue supports keyboard jumps in " + colorScheme, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 320, height: 568 });
    const path = "/api/setup/companion-audio/status";
    const status = await (await page.request.get(path)).json();
    const issues = Array.from({ length: 127 }, (_, index) => ({
      ...status.issues[0],
      id: String(index + 1).padStart(64, "0"),
      title: "Edition" + (index + 1) + " " + "Long".repeat(60),
      retryable: index % 25 !== 0,
    }));
    await page.route(
      url => url.pathname === path,
      async route => {
        const offset = Number(new URL(route.request().url()).searchParams.get("offset"));
        await route.fulfill({
          json: {
            ...status,
            reviewRequired: issues.length,
            issueRevision: "queue-one",
            issueOffset: offset,
            issues: issues.slice(offset, offset + 25),
            message: "127 items need preparation review.",
          },
        });
      },
    );
    await page.goto("/#activity");
    const open = page.getByRole("button", { name: "View preparation issues" });
    await open.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Companion preparation" });
    const next = dialog.getByRole("button", { name: "Next page of preparation issues" });
    await next.press("Enter");
    await expect(dialog.getByText(/26 to 50 of 127/)).toBeVisible();
    await expect(next).toBeFocused();
    await expect(dialog.getByRole("button", { name: /Retry preparation: Edition26 / })).toHaveCount(0);
    await verifyField(page, ".issue-pager input");
    const pageNumber = dialog.getByRole("textbox", { name: "Page", exact: true });
    await pageNumber.fill("6");
    await pageNumber.press("Enter");
    await expect(dialog.getByText(/126 to 127 of 127/)).toBeVisible();
    await expect(pageNumber).toBeFocused();
    await expect(dialog.getByRole("button", { name: /Retry preparation: Edition127 / })).toBeVisible();
    for (const percent of [100, 200]) {
      await page.evaluate(size => {
        document.documentElement.style.fontSize = size + "%";
      }, percent);
      const overflow = await dialog.evaluate(element =>
        [element, ...element.querySelectorAll(".dialog-content, .issue-pager, li")]
          .filter(el => el.scrollWidth > el.clientWidth + 1)
          .map(el => el.className),
      );
      expect(overflow).toEqual([]);
    }
    await page.keyboard.press("Escape");
    await expect(open).toBeFocused();
  });
}
