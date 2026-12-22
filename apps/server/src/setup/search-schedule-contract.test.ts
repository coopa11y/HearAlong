import { readFileSync } from "node:fs";
import { defaultSearchSchedule, searchScheduleLimits } from "@hearalong/shared";
import { expect, it } from "vitest";
import { validScheduleOptions } from "./search-schedule-validation.js";

interface Examples {
  version: number;
  defaults: typeof defaultSearchSchedule;
  bounds: typeof searchScheduleLimits;
  invalidNumbers: unknown[];
  cases: [Record<string, unknown>, boolean][];
  windows: [number, number, number, number][];
}

it("shares v1 schedule examples with the independent controller validator", () => {
  const fixture = new URL("../../../../test/fixtures/search-schedule.v1.json", import.meta.url);
  const examples = JSON.parse(readFileSync(fixture, "utf8")) as Examples;
  expect(examples.version).toBe(1);
  expect(defaultSearchSchedule).toEqual(examples.defaults);
  expect(searchScheduleLimits).toEqual(examples.bounds);
  for (const [change, accepted] of examples.cases) {
    expect(validScheduleOptions({ ...examples.defaults, ...change })).toBe(accepted);
  }
  const active = { ...examples.defaults, enabled: true, radarr: true };
  for (const [startHour, endHour] of examples.windows) {
    expect(validScheduleOptions({ ...active, startHour, endHour })).toBe(true);
  }
  for (const [field, [min, max]] of Object.entries(examples.bounds)) {
    for (const value of [min, max]) expect(validScheduleOptions({ ...active, [field]: value })).toBe(true);
    for (const value of [min - 1, max + 1, ...examples.invalidNumbers]) {
      expect(validScheduleOptions({ ...active, [field]: value })).toBe(false);
    }
  }
});
