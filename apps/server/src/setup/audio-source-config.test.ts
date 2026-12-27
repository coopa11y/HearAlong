import { expect, it, vi } from "vitest";
import { parseAudioSourceConfig } from "./audio-source-config.js";

vi.mock("./media-directories.js", () => ({ readableDirectory: async () => true }));

it("accepts nested companion roots but rejects conflicting destinations for the same root", async () => {
  const outer = { normalPath: "/library", companionPath: "/companions/all" };
  const inner = { normalPath: "/library/tv", companionPath: "/companions/shows" };
  const parse = (pathMappings: (typeof outer)[]) =>
    parseAudioSourceConfig({ source: "separate-library", pathMappings });
  await expect(parse([outer, inner])).resolves.toMatchObject({ pathMappings: [outer, inner] });
  await expect(parse([outer, { ...outer, normalPath: "/library/" }])).resolves.toMatchObject({ pathMappings: [outer] });
  await expect(parse([outer, { normalPath: "/library/", companionPath: "/wrong" }])).rejects.toThrow(
    "cannot map to two",
  );
});
