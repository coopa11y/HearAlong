import { afterEach, expect, it, vi } from "vitest";
import {
  preparationConfidenceFromEnvironment,
  preparationControlRoot,
  preparationStateFile,
} from "./preparation-config.js";

afterEach(() => vi.unstubAllEnvs());

it("keeps legacy deployment settings while preferring the companion preparation names", () => {
  vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", undefined);
  vi.stubEnv("HEARALONG_PREPARATION_CONTROL_PATH", undefined);
  vi.stubEnv("HEARALONG_PREPARATION_MINIMUM_CONFIDENCE", undefined);
  vi.stubEnv("ADSYNC_STATE_PATH", "/legacy/state.json");
  vi.stubEnv("ADSYNC_CONTROL_PATH", "/legacy/requests");
  vi.stubEnv("ADSYNC_MINIMUM_CONFIDENCE", "0.92");
  expect(preparationStateFile()).toBe("/legacy/state.json");
  expect(preparationControlRoot()).toBe("/legacy/requests");
  expect(preparationConfidenceFromEnvironment()).toBe(0.92);

  vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", "/prepared/state.json");
  vi.stubEnv("HEARALONG_PREPARATION_CONTROL_PATH", "/prepared/requests");
  vi.stubEnv("HEARALONG_PREPARATION_MINIMUM_CONFIDENCE", "0.94");
  expect(preparationStateFile()).toBe("/prepared/state.json");
  expect(preparationControlRoot()).toBe("/prepared/requests");
  expect(preparationConfidenceFromEnvironment()).toBe(0.94);
});
