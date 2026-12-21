import type { Page } from "@playwright/test";
import type { SessionStatus } from "@hearalong/shared";
import { test, expect } from "./fixture.js";

const options = (page: Page) => page.getByRole("button", { name: "Audio options…" });
const stop = (page: Page) => page.getByRole("button", { name: "Stop headphone audio" });
const media = (page: Page) => page.locator("audio").first();

async function fixture(page: Page, sample: (status: SessionStatus, session: string | null) => void | Promise<void>) {
  const commands: string[] = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.endsWith("/control") || path.endsWith("/prepare")) commands.push(path);
  });
  const start = Date.now();
  await page.route(url => url.pathname === "/api/session", async route => {
    const status: SessionStatus = await (await route.fetch()).json();
    if (status.nowPlaying) {
      // Unknown provider runtime selects file playback. The fixture serves a
      // seekable WAV, not HLS. Keep Chromium and its real media APIs intact.
      status.nowPlaying.durationMs = 0;
      status.nowPlaying.positionMs = 5_000 + Date.now() - start;
    }
    await sample(status, new URL(route.request().url()).searchParams.get("sessionId"));
    await route.fulfill({ json: status });
  });
  await page.goto("/");
  return commands;
}

async function join(page: Page) {
  await page.getByRole("button", { name: "Join companion audio" }).press("Enter");
}

async function expectProgress(page: Page) {
  const element = media(page);
  await expect(element).toHaveJSProperty("paused", false);
  const time = await element.evaluate((audio: HTMLAudioElement) => audio.currentTime);
  await expect.poll(() => element.evaluate((audio: HTMLAudioElement) => audio.currentTime)).toBeGreaterThan(time + 0.2);
  await expect(stop(page)).toBeVisible();
}

test("withdrawn companion releases a playing source and preserves a keyboard destination", async ({ page }) => {
  let available = true;
  const commands = await fixture(page, status => {
    if (!available) status.companionAudio = { available: false, reason: "Track withdrawn", streamTitle: null,
      streamIndex: null, streams: [] };
  });
  await join(page);
  await expectProgress(page);
  await expect(stop(page)).toBeFocused();
  available = false;
  await expect(page.getByText("Track withdrawn")).toBeVisible();
  await expect(media(page)).toHaveJSProperty("paused", true);
  await expect(media(page)).not.toHaveAttribute("src");
  await expect(page.locator("main h1")).toBeFocused();
  expect(commands).toEqual([]);
});

test("same title after two idle polls resumes advancing on a fresh source without a TV command", async ({ page }) => {
  let idle = false;
  let idlePolls = 0;
  let loads = 0;
  page.on("request", request => { if (request.url().includes("/api/audio/file.m4a")) loads++; });
  const commands = await fixture(page, status => {
    if (!idle) return;
    idlePolls++;
    Object.assign(status, { state: "idle", nowPlaying: null, availableSessions: [], sessionId: null, deviceName: null,
      companionAudio: { available: false, reason: null, streamTitle: null, streamIndex: null, streams: [] } });
  });
  await join(page);
  await expectProgress(page);
  idle = true;
  await expect(page.getByRole("heading", { name: "Waiting for playback" })).toBeVisible();
  await expect(media(page)).toHaveJSProperty("paused", true);
  await expect(stop(page)).toBeVisible();
  await expect.poll(() => idlePolls).toBeGreaterThanOrEqual(2);
  const before = loads;
  idle = false;
  await expect.poll(() => loads).toBeGreaterThan(before);
  await expectProgress(page);
  await expect(page.getByText("In sync", { exact: true })).toBeVisible();
  expect(commands).toEqual([]);
});

for (const cancel of [false, true]) {
  test("a delayed join locks track selection until " + (cancel ? "cancel" : "confirmation"), async ({ page }) => {
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const streams: Array<string | null> = [];
    await page.route("**/api/audio/file.m4a*", async route => {
      streams.push(new URL(route.request().url()).searchParams.get("streamIndex"));
      await pending;
      await route.continue();
    });
    const commands = await fixture(page, () => undefined);
    await join(page);
    await expect.poll(() => streams.length).toBeGreaterThan(0);
    await options(page).click();
    const dialog = page.getByRole("dialog");
    const selector = dialog.getByRole("combobox", { name: /Headphone audio/ });
    try {
      await expect(selector).toBeDisabled();
      await expect(selector).toHaveAccessibleDescription(/Track choices will be available/);
      await selector.focus();
      await page.keyboard.press("ArrowDown");
      await expect(selector).toHaveValue("2");
      const button = dialog.getByRole("button", { name: "Cancel connecting headphones" });
      await expect(button).toBeEnabled();
      if (cancel) await button.click();
      else await page.keyboard.press("Escape");
    } finally { release(); }
    await expect(options(page)).toBeFocused();
    if (cancel) {
      await expect(page.getByRole("button", { name: "Join companion audio" })).toBeVisible();
      await expect(media(page)).toHaveJSProperty("paused", true);
      await expect(media(page)).not.toHaveAttribute("src");
    } else {
      await expectProgress(page);
      await expect(media(page)).toHaveAttribute("src", /streamIndex=2/);
      await expect(page.locator(".playback-track-summary")).toContainText("English Audio Description");
      expect(await page.evaluate(() => navigator.mediaSession.metadata?.album)).toBe("English Audio Description");
    }
    expect(new Set(streams)).toEqual(new Set(["2"]));
    expect(commands).toEqual([]);
  });
}

for (const unavailable of [false, true]) {
  test("device selector stays focused when the requested TV is " + (unavailable ? "missing" : "confirmed"), async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const commands = await fixture(page, async (status, id) => {
      const other = { id: "second", deviceName: "Second TV", title: "A much longer program title", paused: false };
      if (id === other.id) {
        await pending;
        if (unavailable) return; // A provider returning the first device is not confirmation.
        status.sessionId = other.id;
        status.deviceName = other.deviceName;
      }
      status.availableSessions.push(other);
    });
    await join(page);
    await expectProgress(page);
    await options(page).click();
    const dialog = page.getByRole("dialog");
    const picker = dialog.getByRole("combobox", { name: "Playback device" });
    await picker.focus();
    await picker.selectOption("second");
    try {
      await expect(picker).toBeFocused();
      await expect(picker).toHaveAttribute("aria-busy", "true");
      await expect(media(page)).toHaveJSProperty("paused", true);
      await expect(dialog.getByText(/Switching devices ends/)).toBeVisible();
    } finally { release(); }
    await expect(picker).not.toHaveAttribute("aria-busy");
    await expect(picker).toBeFocused();
    if (unavailable) {
      await expect(dialog.getByText(/That playback device is unavailable/)).toBeVisible();
      await expect(picker).toHaveValue("");
    } else {
      await expect(picker).toHaveValue("second");
      await expect(dialog.locator(".audio-choice").first()).toContainText("Second TV — A much longer program title");
    }
    await page.keyboard.press("Tab");
    await expect(dialog.locator(":focus")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(page.locator("main :focus")).toHaveCount(1);
    expect(commands).toEqual([]);
  });
}
