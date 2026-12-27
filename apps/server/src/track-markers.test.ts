import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { embyAudioStreamOptions } from "./emby.js";
import { selectAdStream } from "./probed-tracks.js";

const { examples } = JSON.parse(
  readFileSync(new URL("../../../packages/shared/src/track-markers.json", import.meta.url), "utf8"),
) as {
  examples: { title: string; flagged: boolean; described: boolean }[];
};
it.each(examples)(
  "classifies $title the same through provider metadata and media probes",
  ({ title, flagged, described }) => {
    const [option] = embyAudioStreamOptions([
      { Type: "Audio", Index: 1, Title: title, Language: "spa", IsVisualImpaired: flagged },
    ]);
    expect(option?.audioDescription).toBe(described);
    expect(
      selectAdStream([
        { index: 0, codec_type: "audio", tags: { title: "Español", language: "spa" } },
        {
          index: 1,
          codec_type: "audio",
          tags: { title, language: "spa" },
          disposition: { visual_impaired: Number(flagged) },
        },
      ])?.index ?? null,
    ).toBe(described ? 1 : null);
  },
);
