import { beforeAll, describe, expect, it } from "vitest";
import { audioCommandArguments, overlayPathFor } from "./media.js";
import { selectAdStream } from "./probed-tracks.js";
import { browserAudioCommandArguments } from "./browser-audio.js";
import { applyPersistentRuntime } from "./config.js";

beforeAll(() =>
  applyPersistentRuntime({
    companionAudioSource: "separate-library",
    companionAudioPathMappings: [{ normalPath: "/media", companionPath: "/media-ad" }],
  }),
);

describe("browserAudioCommandArguments", () => {
  it("creates a fast-start seekable AAC companion", () => {
    const args = browserAudioCommandArguments("/media/movie.mkv", 2, "/cache/movie.m4a");

    expect(args[args.indexOf("-c:a") + 1]).toBe("aac");
    expect(args[args.indexOf("-movflags") + 1]).toBe("+faststart");
    expect(args).toContain("0:2");
    expect(args.at(-1)).toBe("/cache/movie.m4a");
  });
});

describe("audioCommandArguments", () => {
  it("bursts an initial phone buffer before reading the source in real time", () => {
    const args = audioCommandArguments("/media/movie.mkv", 2, 1250);

    expect(args).toContain("-readrate");
    expect(args).toContain("-readrate_initial_burst");
    expect(args[args.indexOf("-readrate_initial_burst") + 1]).toBe("5");
    expect(args.indexOf("-readrate")).toBeLessThan(args.indexOf("-i"));
    expect(args).toContain("1.250");
    expect(args).toContain("0:2");
  });
});

describe("overlayPathFor", () => {
  it("uses the most specific root in either order without matching siblings", () => {
    const parent = { normalPath: "/library", companionPath: "/companion/all" };
    const child = { normalPath: "/library/tv", companionPath: "/companion/shows" };
    for (const rows of [
      [parent, child],
      [child, parent],
    ]) {
      expect(overlayPathFor("/library/tv/S01/E01.mkv", rows)).toBe("/companion/shows/S01/E01.mkv");
      expect(overlayPathFor("/library/tv-movies/file.mkv", rows)).toBe("/companion/all/tv-movies/file.mkv");
      expect(overlayPathFor("/library2/file.mkv", rows)).toBeNull();
    }
    expect(
      overlayPathFor("/library/tv/episode.mkv", [
        child,
        { ...child, normalPath: "/library/tv/", companionPath: "/other" },
      ]),
    ).toBeNull();
  });
  it("maps normal media into the configured description library", () => {
    expect(overlayPathFor("/media/Series/Season 01/Episode.mkv")).toBe("/media-ad/Series/Season 01/Episode.mkv");
  });

  it("rejects attempts to escape a configured media root", () => {
    expect(overlayPathFor("/media/../../config/system.xml")).toBeNull();
  });

  it("rejects paths outside configured media roots", () => {
    expect(overlayPathFor("/downloads/file.mkv")).toBeNull();
  });
});

describe("selectAdStream", () => {
  it("prefers a visual-impaired stream", () => {
    const selected = selectAdStream([
      { index: 1, codec_type: "audio", tags: { title: "English" }, disposition: {} },
      {
        index: 2,
        codec_type: "audio",
        tags: { title: "English Audio Description" },
        disposition: { visual_impaired: 1 },
      },
    ]);
    expect(selected?.index).toBe(2);
  });

  it("accepts the only audio stream in a validated AD file", () => {
    const selected = selectAdStream([{ index: 4, codec_type: "audio", tags: { language: "eng" } }]);
    expect(selected?.index).toBe(4);
  });

  it("does not guess between unlabeled tracks", () => {
    const selected = selectAdStream([
      { index: 1, codec_type: "audio", tags: { title: "English" } },
      { index: 2, codec_type: "audio", tags: { title: "English 2" } },
    ]);
    expect(selected).toBeNull();
  });
});
