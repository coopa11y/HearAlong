import { afterEach, expect, it, vi } from "vitest";
import { pathConfigurationIssues } from "./check-media-paths.js";
import { localMediaPath } from "./media-paths.js";
import { primaryPathsOverride } from "./path-overrides.js";
import { canonicalMediaPath, receiptPathFor } from "./preparation-roots.js";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("identifies a conflicting older Compose alias and checks the corrected movie and show paths", () => {
  const movies = { embyPath: "/movies", containerPath: "/mnt/movies" };
  const shows = { embyPath: "/shows", containerPath: "/mnt/shows" };
  const alias = { embyPath: "/films", containerPath: "/mnt/movies/." };
  const deploy = () => vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([movies, shows, alias]));
  deploy();
  expect(pathConfigurationIssues()).toEqual([expect.stringMatching(/MEDIA_PATH_MAPPINGS: Rows 1 and 3.*canonical/)]);
  expect(primaryPathsOverride()?.mappings).toEqual([]);
  alias.containerPath = "/mnt/films";
  deploy();
  expect(pathConfigurationIssues()).toEqual([]);
  const mappings = primaryPathsOverride()!.mappings;
  for (const { embyPath, containerPath } of [movies, shows, alias]) {
    const source = embyPath + "/title.mkv";
    const file = containerPath + "/title.mkv";
    expect(localMediaPath(source)).toBe(file);
    expect(canonicalMediaPath(file, mappings)).toBe(source);
    expect(receiptPathFor(file, "/prepared", mappings)).toMatch(/^\/prepared\/.+\/v2-/);
  }
});
