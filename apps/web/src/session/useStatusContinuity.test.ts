import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionStatus } from "@hearalong/shared";
import { observePosition } from "../media/playbackSupport.js";
import { useStatusContinuity } from "./useStatusContinuity.js";

function sample(item = "first", session = "tv") {
  const status = { sessionId: session, nowPlaying: { id: item } } as SessionStatus;
  observePosition(status, performance.now(), performance.now());
  return status;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function fixture() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  return {
    joined: true,
    status: sample(),
    reconnecting: false,
    joining: { current: false },
    hold: vi.fn(),
    leave: vi.fn(),
    repair: vi.fn(async () => undefined),
  };
}

describe("TV status continuity", () => {
  it("reports an outage immediately but tolerates a brief Wi-Fi dropout", () => {
    const props = fixture();
    const { result, rerender } = renderHook(useStatusContinuity, { initialProps: props });
    rerender({ ...props, reconnecting: true });
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(3_000));
    rerender({ ...props, status: sample() });
    expect(result.current).toBe(false);
    expect(props.hold).not.toHaveBeenCalled();
  });

  it.each(["same", "item changed", "session changed"])("holds stale audio and rechecks the target: %s", scenario => {
    const props = fixture();
    const { result, rerender } = renderHook(useStatusContinuity, { initialProps: props });
    act(() => vi.advanceTimersByTime(4_000));
    expect(result.current).toBe(true);
    expect(props.hold).toHaveBeenCalledOnce();
    rerender({
      ...props,
      status: sample(
        scenario === "item changed" ? "second" : "first",
        scenario === "session changed" ? "other-tv" : "tv",
      ),
    });
    expect(result.current).toBe(false);
    expect(props.repair).toHaveBeenCalledTimes(scenario === "same" ? 1 : 0);
    expect(props.leave).toHaveBeenCalledTimes(scenario === "session changed" ? 1 : 0);
  });
});
