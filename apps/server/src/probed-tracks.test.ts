import { expect, it, vi } from "vitest";
import { preferredCompanionTrack } from "./media.js";
import * as tracks from "./probed-tracks.js";

it("preserves mixed-language choices while ranking at most once, only for untyped prepared tracks", () => {
  const options = [
    { index: 1, codec_type: "audio", tags: { title: "English", language: "eng" } },
    { index: 3, codec_type: "audio", tags: { title: "Spanish", language: "spa" } },
    { index: 5, codec_type: "audio", tags: { title: "Spanish", language: "spa" }, disposition: { visual_impaired: 1 } },
    { index: 9, codec_type: "audio", tags: { title: "Spanish", language: "spa" }, disposition: { visual_impaired: 1 } },
  ];
  const streams = tracks.probeAudioStreamOptions(options);
  const rank = vi.spyOn(tracks, "selectAdStream");
  try {
    const previous = streams.find(stream => stream.index === tracks.selectAdStream(options)?.index);
    expect(previous?.index).toBe(5);
    expect(rank).toHaveBeenCalledTimes(3);
    rank.mockClear();
    expect(preferredCompanionTrack("embedded", streams, options)).toBe(previous);
    expect(preferredCompanionTrack("separate", streams, options)).toBe(previous);
    expect(preferredCompanionTrack("prepared", streams, options, { kind: "description", language: "spa" })).toBe(
      previous,
    );
    expect(preferredCompanionTrack("prepared", streams, options, { kind: "standard", language: "spa" })?.index).toBe(3);
    expect(
      preferredCompanionTrack("prepared", streams, options, { kind: "description", language: "eng" }),
    ).toBeUndefined();
    expect(rank).not.toHaveBeenCalled();
    expect(preferredCompanionTrack("prepared", streams, options)).toBe(previous);
    expect(rank).toHaveBeenCalledOnce();
    expect(preferredCompanionTrack("prepared", streams.slice(0, 2), options.slice(0, 2))).toBeUndefined();
    expect(rank).toHaveBeenCalledTimes(2);
  } finally {
    rank.mockRestore();
  }
});
