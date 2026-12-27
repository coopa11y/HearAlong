import type { SessionStatus } from "@hearalong/shared";
import { expect, it } from "vitest";
import { headphonePositionSeconds, headphonePrerollMs } from "./playbackSupport.js";

it("uses listener-relative timing at pause for later, earlier, reset and boundaries", () => {
  const paused = (positionMs: number) =>
    ({
      nowPlaying: { id: "fixture", positionMs, durationMs: 20_000, paused: true },
    }) as SessionStatus;
  expect(headphonePositionSeconds(paused(10_000), 500)).toBe(9.5);
  expect(headphonePositionSeconds(paused(10_000), -500)).toBe(10.5);
  expect(headphonePositionSeconds(paused(10_000), 0)).toBe(10);
  expect(headphonePositionSeconds(paused(100), 500)).toBe(0);
  expect(headphonePositionSeconds(paused(19_900), -500)).toBe(20);
  expect(headphonePrerollMs(paused(100), 500)).toBe(0);
  const running = paused(100);
  running.nowPlaying!.paused = false;
  expect(headphonePrerollMs(running, 500)).toBe(400);
  expect(headphonePrerollMs(running, -500)).toBe(0);
});
