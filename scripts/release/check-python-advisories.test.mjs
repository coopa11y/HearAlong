import assert from "node:assert/strict";
import test from "node:test";
import { collectAdvisories, parseWheelLock } from "./check-python-advisories.mjs";

const lock = `# fixture\nexample==1.2.3 --hash=sha256:${"a".repeat(64)}\n`;
const queries = parseWheelLock(lock);

test("accepts a hashed wheel pin and rejects empty or unpinned inventories", () => {
  assert.deepEqual(queries, [{ package: { name: "example", ecosystem: "PyPI" }, version: "1.2.3" }]);
  assert.deepEqual(parseWheelLock(lock.trimEnd() + " --hash=sha256:" + "b".repeat(64)), queries);
  assert.throws(() => parseWheelLock(lock.trimEnd() + " --hash=sha256:invalid"), /wheel/);
  for (const invalid of ["", "# empty", "example>=1.2.3", "example==1.2.3"]) {
    assert.throws(() => parseWheelLock(invalid), /wheel/);
  }
});

test("reports advisories and fails closed on a partial or malformed response", () => {
  assert.deepEqual(collectAdvisories(queries, { results: [{}] }), []);
  assert.deepEqual(collectAdvisories(queries, { results: [{ vulns: [{ id: "TEST-1" }] }] }), [
    "example==1.2.3: TEST-1",
  ]);
  for (const invalid of [
    {},
    { results: [] },
    { results: [null] },
    { results: [{ next_page_token: "more" }] },
    { results: [{ vulns: [{}] }] },
  ]) {
    assert.throws(() => collectAdvisories(queries, invalid), /OSV/);
  }
});
