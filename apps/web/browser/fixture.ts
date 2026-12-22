import { test as base, expect, type Page } from "@playwright/test";

export { expect };
export const test = base.extend({
  page: async ({ page }, use) => {
    const issues: string[] = [];
    page.on("pageerror", error => issues.push(error.message));
    page.on("console", message => {
      // The suite disables service workers to intercept API calls; Playwright logs this itself.
      if (message.type() === "warning" && message.text() === "Service Worker registration blocked by Playwright")
        return;
      if (message.type() === "error" || message.type() === "warning") issues.push(message.text());
    });
    page.on("response", response => {
      if (response.status() >= 400) issues.push(response.status() + " " + response.url());
    });
    await use(page);
    expect(issues).toEqual([]);
  },
});

export async function checkScreen(page: Page, title: RegExp) {
  await expect(page).toHaveTitle(title);
  await expect(page.locator("main h1")).toBeVisible();
  await expect(page.locator("vite-error-overlay")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

export async function verifyField(page: Page, selector: string) {
  const field = page.locator(selector).first();
  await expect(field).toBeVisible();
  const contrast = await field.evaluate(element => {
    const style = getComputedStyle(element);
    const luminance = (css: string) => {
      const [r, g, b] = css.match(/[0-9.]+/g)!.map(value => {
        const c = Number(value) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      if (r === undefined || g === undefined || b === undefined) throw new Error("Expected an RGB field color: " + css);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const edge = luminance(style.borderTopColor);
    let parent = element.parentElement!;
    while (parent.parentElement && getComputedStyle(parent).backgroundColor === "rgba(0, 0, 0, 0)")
      parent = parent.parentElement;
    return [style.backgroundColor, getComputedStyle(parent).backgroundColor].map(color => {
      const surface = luminance(color);
      return (Math.max(surface, edge) + 0.05) / (Math.min(surface, edge) + 0.05);
    });
  });
  expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5);
  await field.focus();
  await field.press("Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(field).toBeFocused();
  await expect(field).toHaveCSS("outline-style", "solid");
}
