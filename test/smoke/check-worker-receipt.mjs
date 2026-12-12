import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateReceipt } from "../../apps/server/dist/receipts.js";

const log = readFileSync(process.argv[2] === "-" ? 0 : process.argv[2], "utf8");
const receipt = log.split(/\r?\n/).map((line) => {
  try { return JSON.parse(line); } catch { return null; }
}).find((entry) => entry?.status === "pass" && entry.receipt)?.receipt;
assert.ok(receipt, "The default worker must emit a synthetic ready receipt.");
assert.ok(validateReceipt(receipt, "/media/Synthetic Test/Synthetic Test.mkv", 0.9), "The application must accept the default worker receipt.");
assert.equal(typeof receipt.sourceSize, "string");
assert.equal(typeof receipt.sourceMtimeNs, "string");
console.log("Default worker and application receipt contract passed.");
