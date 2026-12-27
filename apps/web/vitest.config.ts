import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { readFileSync } from "node:fs";

const packageJson = JSON.parse(readFileSync(new globalThis.URL("./package.json", import.meta.url), "utf8")) as {
  version: string;
};

export default defineConfig({
  plugins: [react()],
  define: {
    __APP_VERSION__: JSON.stringify(packageJson.version),
  },
  test: {
    ...(process.env.CI === "true" ? { reporters: ["default", "../../scripts/release/require-tests.mjs"] } : {}),
    maxWorkers: 2,
    testTimeout: 15_000,
    environment: "jsdom",
    setupFiles: ["./src/test-setup.ts"],
  },
});
