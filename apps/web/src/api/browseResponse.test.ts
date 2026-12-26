import { expect, it } from "vitest";
import { library } from "../library/browseFixture.js";
import { matchesResponse } from "./responseContract.js";

it("validates the counts, filters and tracks used by Browse without rejecting extra fields", () => {
  const check = (fields: object) => matchesResponse("/api/library?limit=100", { ...library, ...fields });
  expect(check({ futureField: true })).toBe(true);
  for (const contentTypes of [undefined, {}, [null], [{ value: "movie" }]]) expect(check({ contentTypes })).toBe(false);
  for (const mediaTypeCounts of [null, undefined, {}, { movies: 1, episodes: -1 }])
    expect(check({ mediaTypeCounts })).toBe(false);
  expect(check({ items: [{ ...library.items[0], companionTracks: [{ language: {} }] }] })).toBe(false);
});
