import { expect, it, vi } from "vitest";
import { observePosition, positionNow } from "./playbackSupport.js";
import { idleStatus } from "../playerFixture.js";

it.each([
  [1500, 1600, 1640, false, 31520],
  [1500, 1600, 1640, true, 30000],
  [1500, 3100, 3140, false, 31520],
  [1500, 100, 140, false, 31520],
] as const)(
  "counts provider age %i through %i ms of server work and %i ms total (paused=%s)",
  (positionSampleAgeMs, serverElapsedMs, elapsed, paused, expected) => {
    const status = {
      ...idleStatus,
      state: "ready" as const,
      positionSampleAgeMs,
      serverElapsedMs,
      nowPlaying: {
        id: "fixture",
        title: "Fixture",
        subtitle: null,
        seriesName: null,
        paused,
        durationMs: 120000,
        positionMs: 30000,
      },
    };
    const now = vi.spyOn(performance, "now").mockReturnValue(elapsed);
    try {
      observePosition(status, 0, elapsed);
      expect(positionNow(status)).toBe(expected);
    } finally {
      now.mockRestore();
    }
  },
);
