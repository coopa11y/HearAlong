import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { SessionStatus } from "@hearalong/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEpisodeFollowing } from "./useEpisodeFollowing.js";

const status = (id: string): SessionStatus => ({
  state: "ready",
  sessionId: "living-room",
  deviceName: "Living Room TV",
  availableSessions: [{ id: "living-room", deviceName: "Living Room TV", title: "Test Series", paused: false }],
  nowPlaying: {
    id,
    title: "Test Series",
    subtitle: id,
    seriesName: "Test Series",
    positionMs: 5_000,
    durationMs: 60_000,
    paused: false,
  },
  televisionAudio: {
    selectedIndex: 1,
    streams: [{ index: 1, label: "English", language: "eng", audioDescription: false }],
  },
  companionAudio: {
    available: true,
    reason: null,
    streamIndex: 2,
    streamTitle: "English AD",
    streams: [{ index: 2, label: "English AD", language: "eng", audioDescription: true }],
  },
  checkedAt: "2026-11-23T00:00:00.000Z",
});

describe("next-episode following", () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function gapFixture(behavior: "ask" | "always" | "stop", receiver = "living-room") {
    const active = status("episode-1");
    const idle = { ...active, sessionId: null, nowPlaying: null, availableSessions: [] };
    const next = { ...active, sessionId: receiver };
    const options = {
      joined: true,
      behavior,
      offsetMs: 0,
      companionStreamIndexRef: { current: 2 },
      joinedTargetRef: { current: status("episode-1") },
      joiningRef: { current: false },
      fetchStatus: vi.fn(async () => next),
      startAudio: vi.fn(async () => undefined),
      suspendPlayback: vi.fn(),
      synchronizePhonePlayback: vi.fn(async () => undefined),
      leave: vi.fn(),
      setError: vi.fn(),
    };
    const view = renderHook((sample: SessionStatus) => useEpisodeFollowing({ ...options, status: sample }), {
      initialProps: active,
    });
    view.rerender(idle);
    return { ...view, ...options, next, idle };
  }

  it.each(["ask", "always"] as const)(
    "rebuilds a suspended source on the same receiver without re-prompting (%s)",
    async behavior => {
      const fixture = gapFixture(behavior);
      fixture.rerender({ ...fixture.idle });
      expect(fixture.suspendPlayback).toHaveBeenCalledOnce();
      fixture.rerender(fixture.next);
      await waitFor(() => expect(fixture.synchronizePhonePlayback).toHaveBeenCalledExactlyOnceWith(fixture.next, true));
      expect(fixture.startAudio).toHaveBeenCalledExactlyOnceWith(fixture.next, 0, 2, true);
      expect(fixture.result.current.pendingStatus).toBeNull();
      expect(fixture.leave).not.toHaveBeenCalled();
    },
  );

  it("stops rather than resuming the old cut after the same title changes editions", () => {
    const fixture = gapFixture("always");
    fixture.rerender({ ...fixture.next, playbackTarget: "alternate-cut" });
    expect(fixture.leave).toHaveBeenCalledOnce();
    expect(fixture.setError).toHaveBeenCalledWith(expect.stringContaining("Join again"));
    expect(fixture.startAudio).not.toHaveBeenCalled();
  });

  it("does not resume the same title on a different receiver", () => {
    const fixture = gapFixture("always", "bedroom");
    fixture.rerender(fixture.next);
    expect(fixture.leave).toHaveBeenCalledOnce();
    expect(fixture.startAudio).not.toHaveBeenCalled();
  });

  it("stops at the gap when requested, otherwise expires the grace period after 30 seconds", () => {
    vi.useFakeTimers();
    const stop = gapFixture("stop");
    expect(stop.leave).toHaveBeenCalledOnce();
    const wait = gapFixture("ask");
    act(() => vi.advanceTimersByTime(29_999));
    expect(wait.leave).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(wait.leave).toHaveBeenCalledOnce();
    expect(wait.startAudio).not.toHaveBeenCalled();
  });

  it("asks before following a different title after a gap", () => {
    const fixture = gapFixture("ask");
    fixture.rerender(status("episode-2"));
    expect(fixture.result.current.pendingStatus?.nowPlaying?.id).toBe("episode-2");
    expect(fixture.startAudio).not.toHaveBeenCalled();
    act(() => fixture.result.current.stopFollowing());
    expect(fixture.leave).toHaveBeenCalledOnce();
  });

  it("asks at the boundary and only continues after the user confirms", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        requests.push(String(input));
        return new Response(JSON.stringify({ changed: false }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );
    const joinedTargetRef: { current: SessionStatus | null } = { current: status("episode-1") };
    const joiningRef = { current: false };
    const startAudio = vi.fn(async (next: SessionStatus) => {
      joinedTargetRef.current = next;
    });
    const synchronizePhonePlayback = vi.fn(async () => undefined);
    const leave = vi.fn();
    const releasePlayback = vi.fn();
    const props = {
      joined: true,
      behavior: "ask" as const,
      status: status("episode-1"),
      offsetMs: 0,
      companionStreamIndexRef: { current: 2 },
      joinedTargetRef,
      joiningRef,
      fetchStatus: vi.fn(async () => status("episode-3")),
      startAudio,
      suspendPlayback: releasePlayback,
      synchronizePhonePlayback,
      leave,
      setError: vi.fn(),
    };
    const { result, rerender } = renderHook(next => useEpisodeFollowing(next), { initialProps: props });

    rerender({ ...props, status: status("episode-2") });
    await waitFor(() => expect(result.current.pendingStatus?.nowPlaying?.id).toBe("episode-2"));
    expect(startAudio).not.toHaveBeenCalled();
    expect(releasePlayback).toHaveBeenCalledOnce();
    rerender({ ...props, status: status("episode-3") });
    await waitFor(() => expect(result.current.pendingStatus?.nowPlaying?.id).toBe("episode-3"));

    act(() => result.current.continueFollowing());
    await waitFor(() => expect(synchronizePhonePlayback).toHaveBeenCalledOnce());
    expect(startAudio).toHaveBeenCalledExactlyOnceWith(status("episode-3"), 0, 2, true);
    expect(requests).toEqual([]);
    expect(requests.some(url => url.includes("/Sessions/Playing"))).toBe(false);
    expect(leave).not.toHaveBeenCalled();
  });

  it("disconnects at the boundary when the user preference is stop", async () => {
    const startAudio = vi.fn(async () => undefined);
    const leave = vi.fn();
    const { result } = renderHook(() =>
      useEpisodeFollowing({
        joined: true,
        behavior: "stop",
        status: status("episode-2"),
        offsetMs: 0,
        companionStreamIndexRef: { current: 2 },
        joinedTargetRef: { current: status("episode-1") },
        joiningRef: { current: false },
        fetchStatus: vi.fn(async () => status("episode-2")),
        startAudio,
        suspendPlayback: vi.fn(),
        synchronizePhonePlayback: vi.fn(async () => undefined),
        leave,
        setError: vi.fn(),
      }),
    );

    await waitFor(() => expect(leave).toHaveBeenCalledOnce());
    expect(startAudio).not.toHaveBeenCalled();
    expect(result.current.pendingStatus).toBeNull();
  });

  it("stops from the ask dialog without starting the next companion track", async () => {
    const joinedTargetRef: { current: SessionStatus | null } = { current: status("episode-1") };
    const startAudio = vi.fn(async () => undefined);
    const leave = vi.fn();
    const props = {
      joined: true,
      behavior: "ask" as const,
      status: status("episode-2"),
      offsetMs: 0,
      companionStreamIndexRef: { current: 2 },
      joinedTargetRef,
      joiningRef: { current: false },
      fetchStatus: vi.fn(async () => status("episode-2")),
      startAudio,
      suspendPlayback: vi.fn(),
      synchronizePhonePlayback: vi.fn(async () => undefined),
      leave,
      setError: vi.fn(),
    };
    const { result } = renderHook(() => useEpisodeFollowing(props));
    await waitFor(() => expect(result.current.pendingStatus?.nowPlaying?.id).toBe("episode-2"));

    act(() => result.current.stopFollowing());

    expect(leave).toHaveBeenCalledOnce();
    expect(startAudio).not.toHaveBeenCalled();
    expect(result.current.pendingStatus).toBeNull();
  });
});
