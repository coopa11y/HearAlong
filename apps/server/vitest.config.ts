import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    ...(process.env.CI === "true" ? { reporters: ["default", "../../scripts/release/require-tests.mjs"] } : {}),
    exclude: ["dist/**", "node_modules/**"],
    // Password tests use the real memory-hard parameters. Bound parallel suites,
    // rather than reducing password strength or hiding collisions with retries.
    maxWorkers: 2,
    testTimeout: 20_000,
    env: {
      EMBY_URL: "http://emby.test",
      EMBY_API_KEY: "test-key",
      EMBY_USER_ID: "test-user",
      HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS: "http://emby.test,http://jellyfin.test,http://emby,http://fixture.test",
    },
  },
});
