import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function currentAliases() {
  const table = {};
  for (const size of [2, 3]) {
    for (let number = 0; number < 26 ** size; number++) {
      const code = Array.from({ length: size }, (_, index) =>
        String.fromCharCode(97 + (Math.floor(number / 26 ** (size - index - 1)) % 26)),
      ).join("");
      const language = new Intl.Locale(code).language;
      if (language !== code && /^[a-z]{2,3}$/.test(language)) table[code] = language;
    }
  }
  return table;
}

const runtime = process.argv.includes("--check-runtime");
if (runtime || process.argv.includes("--check")) {
  const checkedIn = JSON.parse(
    readFileSync(new URL("../packages/shared/src/language-aliases.json", import.meta.url), "utf8"),
  );
  const entries = Object.entries(checkedIn);
  assert.ok(entries.length > 400, "The shared alias snapshot is incomplete.");
  assert.deepEqual(Object.keys(checkedIn), Object.keys(checkedIn).sort(), "The alias snapshot must be sorted.");
  for (const [from, to] of entries) {
    assert.ok(
      /^[a-z]{2,3}$/.test(from) &&
        typeof to === "string" &&
        /^[a-z]{2,3}$/.test(to) &&
        from !== to &&
        !Object.hasOwn(checkedIn, to),
      `Invalid alias: ${from}`,
    );
  }
  if (runtime)
    assert.deepEqual(checkedIn, currentAliases(), `Review language alias changes in ICU ${process.versions.icu}.`);
  console.log(
    `Verified ${entries.length} shared language aliases${runtime ? ` against ICU ${process.versions.icu}` : ""}.`,
  );
} else {
  const entries = Object.entries(currentAliases()).sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  const rows = [];
  for (let offset = 0; offset < entries.length; offset += 8) {
    rows.push(
      "  " +
        entries
          .slice(offset, offset + 8)
          .map(([code, language]) => `"${code}": "${language}"`)
          .join(", "),
    );
  }
  console.log("{\n" + rows.join(",\n") + "\n}");
}
