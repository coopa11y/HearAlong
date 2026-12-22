import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const severities = new Set(["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"]);
const imageFamilies = { app: "wolfi", worker: "wolfi", controller: "alpine" };

export function validateInventory(report, expectedImage, expectedFamily = "alpine") {
  if (
    !expectedImage ||
    report?.SchemaVersion !== 2 ||
    report.ArtifactType !== "container_image" ||
    report.ArtifactName !== expectedImage ||
    report.Metadata?.OS?.Family !== expectedFamily ||
    !Array.isArray(report.Results) ||
    !report.Results.some(
      result =>
        result?.Class === "os-pkgs" &&
        result.Type === expectedFamily &&
        typeof result.Target === "string" &&
        result.Target.trim(),
    )
  ) {
    throw new Error(`Expected a complete ${expectedFamily} OS package inventory for the requested image.`);
  }
  const vulnerabilities = [];
  for (const result of report.Results) {
    if (
      !result ||
      typeof result !== "object" ||
      (result.Vulnerabilities != null && !Array.isArray(result.Vulnerabilities))
    ) {
      throw new Error("An inventory result is malformed.");
    }
    for (const entry of result.Vulnerabilities ?? []) {
      if (
        !entry ||
        !severities.has(entry.Severity) ||
        typeof entry.VulnerabilityID !== "string" ||
        !entry.VulnerabilityID
      ) {
        throw new Error("An advisory entry is malformed.");
      }
      vulnerabilities.push(entry);
    }
  }
  const counts = Object.fromEntries(
    [...severities].map(level => [
      level,
      new Set(vulnerabilities.filter(entry => entry.Severity === level).map(entry => entry.VulnerabilityID)).size,
    ]),
  );
  return { counts, serious: counts.HIGH > 0 || counts.CRITICAL > 0 };
}

function main() {
  const gate = process.argv.includes("--gate");
  const deployed = process.argv.includes("--deployed");
  let failed = false;
  const summary = [];
  for (const part of ["app", "worker", "controller"]) {
    const title = `### Image advisories: ${part}`;
    try {
      const report = JSON.parse(readFileSync(`${part}-advisories.json`, "utf8"));
      const family =
        deployed && part === "app" && report.Metadata?.OS?.Family === "alpine" ? "alpine" : imageFamilies[part];
      const inventory = validateInventory(report, process.env[`${part.toUpperCase()}_IMAGE`], family);
      const lines = Object.entries(inventory.counts)
        .filter(([, count]) => count)
        .map(([level, count]) => `- ${level}: ${count} unique advisory IDs`);
      summary.push(title, "", ...(lines.length ? lines : ["- No advisories reported"]), "");
      if (gate && inventory.serious) {
        console.error(`${part}: unresolved High or Critical advisories.`);
        failed = true;
      }
    } catch {
      summary.push(title, "", "- Invalid or incomplete inventory. A clean result cannot be established.", "");
      console.error(`${part}: invalid, missing, or mismatched image inventory.`);
      failed = true;
    }
  }
  if (process.env.GITHUB_STEP_SUMMARY && !gate)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join("\n") + "\n");
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
