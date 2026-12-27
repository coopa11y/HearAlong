import { defineConfig } from "@playwright/test";

const origin = "http://127.0.0.1:4186";

export default defineConfig({
  testDir: "./browser",
  testMatch: "**/*.browser.ts",
  outputDir: "../../.test-runtime/browser",
  workers: 1,
  forbidOnly: process.env.CI === "true",
  reporter: process.env.CI === "true" ? [["list"], ["../../scripts/release/require-tests.mjs"]] : "list",
  use: { baseURL: origin, browserName: "chromium", reducedMotion: "reduce", serviceWorkers: "block" },
  webServer: {
    command: "node ../../test/fixtures/browser/library-ui-fixture.mjs dist",
    url: origin,
    reuseExistingServer: false,
    env: {
      PORT: "4186",
      HOST: "127.0.0.1",
      HEARALONG_FIXTURE_OWNER_MODE: "1",
      HEARALONG_FIXTURE_MULTI_SERVER: "1",
      HEARALONG_FIXTURE_PLUGINS: "1",
      HEARALONG_FIXTURE_PLAYBACK: "1",
      HEARALONG_FIXTURE_TV_AUDIO: "1",
    },
  },
});
