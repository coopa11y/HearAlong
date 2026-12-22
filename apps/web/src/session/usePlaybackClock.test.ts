import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SessionStatus } from "@hearalong/shared";
import type { useCompanionAudio } from "../media/useCompanionAudio.js";
import { usePlaybackClock } from "./usePlaybackClock.js";

function testClock(jump: number, paused: boolean, previousTime: number | null = 29) {
  const update = vi.fn();
  const setDriftMs = vi.fn();
  const audio = { currentTime: 30, seeking: false, paused, readyState: 4 };
  const state = {
    audioRef: { current: audio },
    joined: true,
    progressSampleRef: { current: previousTime },
    joinedTargetRef: { current: { sessionId: "tv", nowPlaying: { id: "item" } } },
    joiningRef: { current: false },
    lastOffsetRef: { current: 0 },
    lastPausedRef: { current: paused },
    setDriftMs,
    synchronizePhonePlayback: vi.fn(async () => undefined),
    timingObjectRef: { current: { query: () => ({ position: 30, velocity: paused ? 0 : 1 }), update } },
  } as unknown as ReturnType<typeof useCompanionAudio>;
  const sampledAt = "2026-12-01T12:00:00.000Z";
  const session = {
    sessionId: "tv",
    nowPlaying: { id: "item", positionMs: (30 + jump) * 1_000, durationMs: 120_000, paused },
    checkedAt: sampledAt,
  } as SessionStatus;
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse(sampledAt));
  try {
    renderHook(() => usePlaybackClock(session, 0, state));
  } finally {
    now.mockRestore();
  }
  return { audio, setDriftMs, update };
}

describe("provider-relative playback clock", () => {
  it.each([null, 30])("requires advancing audio after a fresh source or stall (previous=%s)", previous => {
    expect(testClock(0, false, previous).setDriftMs).toHaveBeenCalledWith(Number.POSITIVE_INFINITY);
    expect(testClock(0, false).setDriftMs).toHaveBeenCalledWith(0);
  });

  it.each([-9, -4, -2, 2, 4, 9])(
    "recovers from a %s second TV seek when the local clock still agrees with the phone",
    jump => {
      const { audio, setDriftMs, update } = testClock(jump, false);
      expect(setDriftMs).toHaveBeenCalledWith(-jump * 1000);
      expect(audio.currentTime).toBeCloseTo(30 + jump, 1);
      expect(update).toHaveBeenCalledWith({ position: audio.currentTime, velocity: 1 });
    },
  );

  it("corrects paused seeks without starting playback", () => {
    const { audio, setDriftMs, update } = testClock(4, true);
    expect(setDriftMs).toHaveBeenCalledWith(-4000);
    expect(audio.currentTime).toBe(34);
    expect(update).toHaveBeenCalledWith({ position: 34, velocity: 0 });
  });
});
