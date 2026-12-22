import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { styleSources } from "./style.mjs";

test("style checks include all maintained sources without needing a Git checkout", t => {
  const root = mkdtempSync(join(tmpdir(), "hearalong-style-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const expected = [
    "apps/server/src/route.ts",
    "apps/web/src/Page.tsx",
    "apps/web/src/theme.css",
    "ops/preparation/test_worker.py",
    "packages/shared/index.ts",
    "scripts/release/check.mjs",
    "test/fixtures/browser/mock.js",
    "vendor/companion-engine/tests/test_sync.py",
  ];
  const generated = ["apps/web/dist/bundle.js", "apps/web/node_modules/pkg/index.js", "apps/web/vite.config.d.ts"];
  for (const name of [...expected, ...generated]) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "");
  }
  assert.deepEqual(styleSources(root), expected);
});
