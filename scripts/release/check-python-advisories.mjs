import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const lockFiles = [
  "ops/preparation/wheels-linux-amd64-cp315.lock",
  "ops/preparation/build-wheels-linux-amd64-cp315.lock",
  "ops/preparation/test-wheels-linux-amd64-cp315.lock",
  "ops/preparation/policy-wheels-linux-amd64-cp315.lock",
];
const lockLine = /^([a-z0-9-]+)==([^\s]+)(?: --hash=sha256:[a-f0-9]{64})+$/;

export function parseWheelLock(source) {
  const pins = [];
  for (const input of source.split(/\r?\n/)) {
    const line = input.trim();
    if (!line || line.startsWith("#")) continue;
    const match = lockLine.exec(line);
    if (!match) throw new Error("Expected an exact version and a wheel hash on each lockfile line.");
    pins.push({ package: { name: match[1], ecosystem: "PyPI" }, version: match[2] });
  }
  if (!pins.length) throw new Error("The Python wheel lock is empty.");
  return pins;
}

export function collectAdvisories(queries, response) {
  if (!Array.isArray(response?.results) || response.results.length !== queries.length) {
    throw new Error("OSV did not return a result for each Python dependency.");
  }
  return response.results.flatMap((result, index) => {
    if (
      !result ||
      typeof result !== "object" ||
      result.next_page_token ||
      result.error ||
      (result.vulns !== undefined && !Array.isArray(result.vulns))
    ) {
      throw new Error("OSV returned an incomplete result.");
    }
    return (result.vulns ?? []).map(vuln => {
      if (typeof vuln?.id !== "string" || !vuln.id) throw new Error("OSV returned an invalid advisory.");
      const pin = queries[index];
      return `${pin.package.name}==${pin.version}: ${vuln.id}`;
    });
  });
}

async function main() {
  const pins = (await Promise.all(lockFiles.map(file => readFile(file, "utf8")))).flatMap(parseWheelLock);
  const queries = [...new Map(pins.map(pin => [`${pin.package.name}==${pin.version}`, pin])).values()];
  const response = await fetch("https://api.osv.dev/v1/querybatch", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ queries }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`OSV lookup failed with HTTP ${response.status}.`);
  const advisories = collectAdvisories(queries, await response.json());
  if (advisories.length) throw new Error(`Python dependencies have advisories:\n${advisories.join("\n")}`);
  console.log(`No OSV advisories reported for ${queries.length} runtime, build and test wheel pins.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
