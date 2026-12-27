import { pathConfigurationIssues } from "./check-media-paths.js";

const issues = pathConfigurationIssues();
if (issues.length) {
  console.error(issues.join("\n"));
  process.exitCode = 1;
} else {
  console.log("Folder overrides passed validation. Check mounted folders separately in Settings.");
}
