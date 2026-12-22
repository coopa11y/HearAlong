import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { pendingStyle } from "./style.mjs";

test("legacy style exceptions cannot cover edits, new tests or new modules", () => {
  const original = "original\n";
  const legacy = { "apps/legacy.ts": createHash("sha256").update(original).digest("hex") };
  const files = ["apps/legacy.ts", "apps/new.tsx", "test/other.test.mjs", "ops/preparation/off_pattern.py"];
  assert.deepEqual(
    pendingStyle(files, legacy, () => "original\r\n"),
    files.slice(1),
  );
  assert.deepEqual(
    pendingStyle(files, legacy, () => "changed"),
    files,
  );
});
