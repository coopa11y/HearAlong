import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import manifest from "../../package.json" with { type: "json" };

test("the contributor guide only invokes available root package scripts", () => {
  const guide = readFileSync(new URL("../../docs/development/testing-and-accessibility.md", import.meta.url), "utf8");
  const scripts = new Set(Array.from(guide.matchAll(/(?:^|`)pnpm (?:run )?([\w:-]+)/gm), match => match[1]));
  for (const command of ["lint:python", "format:check", "format:write"]) assert.ok(scripts.has(command), command);
  for (const command of scripts) {
    if (!command.startsWith("-")) assert.ok(Object.hasOwn(manifest.scripts, command), command);
  }
});
