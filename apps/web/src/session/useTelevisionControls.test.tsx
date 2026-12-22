import type { SessionStatus } from "@hearalong/shared";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useTelevisionControls } from "./useTelevisionControls.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  { paused: false, receiver: "tv" },
  { paused: true, receiver: "tv" },
  { paused: false, receiver: "other" },
])(
  "checks the receiver without replaying a timed-out TV command (paused=$paused, receiver=$receiver)",
  async ({ paused, receiver }) => {
    const timer = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(timer.signal);
    const request = vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise<Response>((_, reject) => {
          const signal = options.signal;
          if (!signal) throw new Error("Missing control timeout");
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    vi.stubGlobal("fetch", request);
    const target = {
      sessionId: "tv",
      playbackTarget: "a".repeat(64),
      nowPlaying: { id: "title", paused },
      companionAudio: { available: true },
    } as SessionStatus;
    const confirmed = { ...target, sessionId: receiver };
    const fetchStatus = vi.fn(async () => confirmed);
    const synchronizePhonePlayback = vi.fn(async () => undefined);
    const audio = document.createElement("audio");
    const pause = vi.spyOn(audio, "pause").mockImplementation(() => undefined);
    const setError = vi.fn();
    const { result } = renderHook(() =>
      useTelevisionControls({
        session: { statusRef: { current: target }, fetchStatus },
        audio: {
          audioRef: { current: audio },
          joiningRef: { current: false },
          synchronizePhonePlayback,
          requireUserResume: vi.fn(),
        },
        enabled: true,
        beginCommand: () => () => true,
        setError,
        leave: vi.fn(),
      }),
    );
    await act(async () => {
      const command = result.current();
      timer.abort(new DOMException("Timed out", "TimeoutError"));
      await command;
    });
    expect(timeout).toHaveBeenCalledWith(8_000);
    expect(request).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(
      expect.stringContaining("/api/session/tv/control"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ command: paused ? "unpause" : "pause", playbackTarget: target.playbackTarget }),
      }),
    );
    expect(pause).toHaveBeenCalledTimes(paused ? 0 : 1);
    expect(setError).toHaveBeenCalledWith(expect.stringContaining("TV command timed out"));
    expect(fetchStatus).toHaveBeenCalledOnce();
    if (receiver === "tv") expect(synchronizePhonePlayback).toHaveBeenCalledWith(confirmed, true);
    else expect(synchronizePhonePlayback).not.toHaveBeenCalled();
  },
);
