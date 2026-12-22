import { act, cleanup, renderHook } from "@testing-library/react";
import type { SessionStatus } from "@hearalong/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMediaSessionControls, usePlaybackWatchdog, useVisibilityPlaybackRecovery } from "./usePlaybackLifecycle.js";

const playingStatus: SessionStatus = {
  state: "ready",
  sessionId: "living-room",
  deviceName: "Living Room TV",
  availableSessions: [],
  nowPlaying: {
    id: "episode-1",
    title: "Test Series",
    subtitle: "First episode",
    seriesName: "Test Series",
    positionMs: 1_000,
    durationMs: 60_000,
    paused: false,
  },
  televisionAudio: { selectedIndex: 1, streams: [] },
  companionAudio: { available: true, reason: null, streamIndex: 2, streamTitle: "English AD", streams: [] },
  checkedAt: "2026-11-23T00:00:00.000Z",
};

class TestAudio extends EventTarget {
  currentTime = 1;
  paused = false;
  playbackRate = 1;
}

describe("playback lifecycle", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    Reflect.deleteProperty(navigator, "mediaSession");
    Reflect.deleteProperty(navigator, "audioSession");
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("recovers when a playing media clock stops advancing", async () => {
    vi.useFakeTimers();
    const recoverPlayback = vi.fn(async () => undefined);
    const requireUserResume = vi.fn();
    const audio = new TestAudio() as unknown as HTMLAudioElement;
    renderHook(() =>
      usePlaybackWatchdog({
        joined: true,
        audioRef: { current: audio },
        statusRef: { current: playingStatus },
        recoverPlayback,
        requireUserResume,
      }),
    );

    await act(async () => vi.advanceTimersByTimeAsync(3_100));

    expect(recoverPlayback).toHaveBeenCalledOnce();
    expect(recoverPlayback).toHaveBeenCalledWith("frozen companion audio");
  });

  it("does not recover while the media clock continues advancing", async () => {
    vi.useFakeTimers();
    const recoverPlayback = vi.fn(async () => undefined);
    const audio = new TestAudio() as unknown as HTMLAudioElement;
    renderHook(() =>
      usePlaybackWatchdog({
        joined: true,
        audioRef: { current: audio },
        statusRef: { current: playingStatus },
        recoverPlayback,
        requireUserResume: vi.fn(),
      }),
    );

    for (let tick = 0; tick < 5; tick += 1) {
      audio.currentTime += 1;
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
    }

    expect(recoverPlayback).not.toHaveBeenCalled();
  });

  it("asks for a user gesture instead of retrying a frozen clock forever", async () => {
    vi.useFakeTimers();
    const recoverPlayback = vi.fn(async () => undefined);
    const requireUserResume = vi.fn();
    const audio = new TestAudio() as unknown as HTMLAudioElement;
    renderHook(() =>
      usePlaybackWatchdog({
        joined: true,
        audioRef: { current: audio },
        statusRef: { current: playingStatus },
        recoverPlayback,
        requireUserResume,
      }),
    );

    await act(async () => vi.advanceTimersByTimeAsync(9_500));

    expect(recoverPlayback).toHaveBeenCalledTimes(2);
    expect(requireUserResume).toHaveBeenCalledOnce();
  });

  it("shares the two-attempt budget with media events and ignores playing events without progress", async () => {
    vi.useFakeTimers();
    const recoverPlayback = vi.fn(async () => undefined);
    const requireUserResume = vi.fn();
    const onProgress = vi.fn();
    const audio = new TestAudio() as unknown as HTMLAudioElement;
    const audioRef = { current: audio };
    const statusRef = { current: playingStatus };
    const { result } = renderHook(() =>
      usePlaybackWatchdog({ joined: true, audioRef, statusRef, recoverPlayback, requireUserResume, onProgress }),
    );
    await act(async () => {
      audio.dispatchEvent(new Event("stalled"));
      audio.dispatchEvent(new Event("error"));
    });
    expect(recoverPlayback).toHaveBeenCalledTimes(1);
    audio.dispatchEvent(new Event("playing"));
    await act(async () => vi.advanceTimersByTimeAsync(3_200));
    expect(recoverPlayback).toHaveBeenCalledTimes(2);
    await act(async () => {
      audio.dispatchEvent(new Event("error"));
      audio.dispatchEvent(new Event("playing"));
    });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(recoverPlayback).toHaveBeenCalledTimes(2);
    expect(requireUserResume).toHaveBeenCalledOnce();
    expect(onProgress).not.toHaveBeenCalled();
    result.current.resetBudget();
    await act(async () => result.current.requestRecovery("return following manual resume"));
    expect(recoverPlayback).toHaveBeenCalledTimes(3);
  });

  it("prepares for background playback and recovers after returning", async () => {
    const recoverPlayback = vi.fn(async () => undefined);
    const detachSynchronization = vi.fn();
    const audio = new TestAudio() as unknown as HTMLAudioElement;
    const timingObject = { update: vi.fn(async () => undefined) };
    const audioSession = Object.assign(new EventTarget(), { type: "auto", state: "active" as const });
    Object.defineProperty(navigator, "audioSession", { configurable: true, value: audioSession });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    renderHook(() =>
      useVisibilityPlaybackRecovery({
        joined: true,
        audioRef: { current: audio },
        statusRef: { current: playingStatus },
        timingObjectRef: { current: timingObject as never },
        detachSynchronization,
        recoverPlayback,
      }),
    );

    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(detachSynchronization).toHaveBeenCalledOnce();
    expect(audioSession.type).toBe("playback");
    expect(audio.playbackRate).toBe(1);

    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(recoverPlayback).toHaveBeenCalledWith("returning to HearAlong");
  });

  it("exposes media controls only while companion audio is joined", () => {
    const actions = new Map<string, MediaSessionActionHandler | null>();
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: {
        setActionHandler(action: string, handler: MediaSessionActionHandler | null) {
          actions.set(action, handler);
        },
      },
    });
    const controlPlayback = vi.fn(async () => undefined);
    const stopPlayback = vi.fn();
    const { rerender } = renderHook(({ active }) => useMediaSessionControls(active, controlPlayback, stopPlayback), {
      initialProps: { active: false },
    });
    expect(actions.size).toBe(0);

    rerender({ active: true });
    expect(actions.get("play")).toBeTypeOf("function");
    expect(actions.get("pause")).toBeTypeOf("function");
    expect(actions.get("stop")).toBeTypeOf("function");
    actions.get("stop")?.({ action: "stop" });
    expect(stopPlayback).toHaveBeenCalledOnce();

    rerender({ active: false });
    expect(actions.get("play")).toBeNull();
    expect(actions.get("pause")).toBeNull();
    expect(actions.get("stop")).toBeNull();
  });
});
