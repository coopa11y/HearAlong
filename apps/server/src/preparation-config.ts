import { existsSync } from "node:fs";

// Older Compose stacks can keep their existing binds and variables while using the new image.
export const preparationStateFile = () =>
  process.env.HEARALONG_PREPARATION_STATE_PATH ??
  process.env.ADSYNC_STATE_PATH ??
  (existsSync("/adsync-state") ? "/adsync-state/remediation.json" : "/preparation-state/remediation.json");

export const preparationControlRoot = () =>
  process.env.HEARALONG_PREPARATION_CONTROL_PATH ??
  process.env.ADSYNC_CONTROL_PATH ??
  (existsSync("/adsync-control") ? "/adsync-control" : "/preparation-control");

export const preparationConfidenceFromEnvironment = () =>
  Number(process.env.HEARALONG_PREPARATION_MINIMUM_CONFIDENCE ?? process.env.ADSYNC_MINIMUM_CONFIDENCE ?? "0.9");
