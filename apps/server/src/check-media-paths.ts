import { companionPathsOverride, primaryPathsOverride } from "./path-overrides.js";

// This runs in the candidate image, before opening any configuration or catalog.
export function pathConfigurationIssues() {
  const overrides = [
    ["HEARALONG_MEDIA_PATH_MAPPINGS", primaryPathsOverride()],
    ["HEARALONG_COMPANION_PATH_MAPPINGS", companionPathsOverride()],
  ] as const;
  return overrides.flatMap(([name, override]) =>
    override?.status === "invalid" ? [`${name}: ${override.issue}`] : [],
  );
}
