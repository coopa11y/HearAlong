import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionPolling, useSessionStatus } from "./useSessionStatus.js";

const baseStatus = {
  state: "idle" as const,
  sessionId: null,
  deviceName: null,
  availableSessions: [{ id: "current", deviceName: "Test player", title: "Lioness", paused: false }],
  nowPlaying: null,
  televisionAudio: { selectedIndex: null, streams: [] },
  companionAudio: { available: false, reason: "No playback", streamIndex: null, streamTitle: null, streams: [] },
  checkedAt: "2026-11-23T00:00:00.000Z",
};

describe("useSessionStatus", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
  });

  it("does not poll offscreen before join; starts and stops immediately with its consumer", async () => {
    const fetcher = vi.fn(async () => Response.json(baseStatus));
    vi.stubGlobal("fetch", fetcher);
    const { rerender } = renderHook(
      ({ enabled }) => {
        useSessionPolling(useSessionStatus(), enabled);
      },
      { initialProps: { enabled: false } },
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_400);
    });
    expect(fetcher).not.toHaveBeenCalled();
    rerender({ enabled: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    rerender({ enabled: false });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_400);
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps a disabled-profile notice after device selection and clears it on restored access", async () => {
    const reason = "Your linked Jellyfin profile is disabled. Ask an administrator to re-enable it.";
    const disabled = {
      ...baseStatus,
      state: "unavailable",
      availableSessions: [],
      companionAudio: { ...baseStatus.companionAudio, reason },
    };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json(disabled))
        .mockResolvedValueOnce(Response.json({ ...baseStatus, sessionId: "current" })),
    );
    const { result } = renderHook(() => useSessionStatus("listener"));
    act(() => {
      result.current.chooseSession("current");
    });
    await act(async () => {
      await result.current.fetchStatus();
    });
    expect(result.current.accessLost).toBe(true);
    expect(result.current.status.companionAudio.reason).toBe(reason);
    await act(async () => {
      await result.current.fetchStatus();
    });
    expect(result.current.accessLost).toBe(false);
    expect(result.current.status.sessionId).toBe("current");
  });

  it("replaces a stale saved session after preserving a short episode-transition gap", async () => {
    localStorage.setItem("hearalong-session-id", "stale");
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        requests.push(url);
        const ready = url.includes("sessionId=current");
        return new Response(
          JSON.stringify(
            ready
              ? {
                  ...baseStatus,
                  state: "ready",
                  sessionId: "current",
                  deviceName: "Test player",
                  nowPlaying: {
                    id: "episode-1",
                    title: "Lioness",
                    subtitle: "S03E01",
                    seriesName: "Lioness",
                    positionMs: 1_000,
                    durationMs: 60_000,
                    paused: false,
                  },
                }
              : baseStatus,
          ),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );

    const { result } = renderHook(() => {
      const session = useSessionStatus();
      useSessionPolling(session, true);
      return session;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_000);
    });
    expect(requests.every(url => url.includes("sessionId=stale"))).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(result.current.status.sessionId).toBe("current");
    expect(localStorage.getItem("hearalong-session-id")).toBe("current");
  });

  it("uses the preferred headphone track on join and the next title without changing the television", async () => {
    let id = "first";
    let playbackTarget = "first-cut";
    const companionAudio = {
      available: true,
      reason: null,
      streamIndex: 2,
      streamTitle: "English description",
      streams: [
        { index: 2, label: "English description", language: "en", audioDescription: true },
        { index: 3, label: "Spanish", language: "es", audioDescription: false },
        { index: 4, label: "Mexican Spanish description", language: "es-mx", audioDescription: true },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          ...baseStatus,
          sessionId: "current",
          state: "ready",
          playbackTarget,
          nowPlaying: { id, title: id, positionMs: 1_000, durationMs: 60_000, paused: true },
          televisionAudio: { selectedIndex: 1, streams: [] },
          companionAudio,
        }),
      ),
    );

    const { result, rerender } = renderHook(
      ({ language }) => useSessionStatus("owner", { companionLanguage: language, companionTrackType: "description" }),
      { initialProps: { language: "es" } },
    );
    await act(async () => {
      await result.current.fetchStatus();
    });
    expect(result.current.selectedCompanionStreamIndex).toBe(4);
    expect(result.current.selectedTelevisionStreamIndex).toBe(1);
    rerender({ language: "fr" });
    expect(result.current.selectedCompanionStreamIndex).toBe(4);
    act(() => {
      expect(result.current.companionForJoin()).toBe(2);
    });
    act(() => {
      result.current.chooseCompanionStream(3);
    });
    rerender({ language: "es" });
    act(() => {
      expect(result.current.companionForJoin()).toBe(3);
    });
    playbackTarget = "alternate-cut";
    await act(async () => {
      await result.current.fetchStatus();
    });
    expect(result.current.selectedCompanionStreamIndex).toBe(4);
    act(() => {
      result.current.chooseCompanionStream(3);
    });
    id = "next";
    await act(async () => {
      await result.current.fetchStatus();
    });
    expect(result.current.selectedCompanionStreamIndex).toBe(4);
    expect(result.current.selectedTelevisionStreamIndex).toBe(1);
  });
});
