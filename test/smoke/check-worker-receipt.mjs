import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { receiptPathFor, validateReceipt } from "../../apps/server/dist/receipts.js";

const log = readFileSync(process.argv[2] === "-" ? 0 : process.argv[2], "utf8");
const result = log
  .split(/\r?\n/)
  .map(line => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  })
  .find(entry => entry?.status === "pass" && entry.receipt);
const receipt = result?.receipt;
assert.ok(receipt, "The default worker must emit a synthetic ready receipt.");
assert.ok(
  validateReceipt(receipt, "/media/Synthetic Test/Synthetic Test.mkv", 0.9),
  "The application must accept the default worker receipt.",
);
const mapping = {
  embyPath: "/media",
  containerPath: "/work/synthetic-test/media",
  alignedAudioGroup: "Synthetic",
  readable: true,
};
assert.equal(
  receiptPathFor("/work/synthetic-test/media/Synthetic Test/Synthetic Test.mkv", "/output", [mapping]),
  result.receiptPath,
);
assert.equal(typeof receipt.sourceSize, "string");
assert.equal(typeof receipt.sourceMtimeNs, "string");
console.log("Default worker and application receipt contract passed.");
