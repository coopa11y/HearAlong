import type { SessionStatus } from "@hearalong/shared";
import { describe, expect, it, vi } from "vitest";
import { waitForPlaybackState } from "./playbackCommand.js";

const status = (sessionId: string, itemId: string, paused: boolean) =>
  ({ sessionId, nowPlaying: { id: itemId, paused } }) as SessionStatus;

describe("playback command confirmation", () => {
  it("rejects a different edition even if the item and session match", async () => {
    const target = { ...status("tv", "title", false), playbackTarget: "original" };
    const fetch = vi.fn().mockResolvedValue({ ...target, playbackTarget: "extended" });
    expect(await waitForPlaybackState(target, false, fetch, () => true)).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each([true, false])(
    "checks the reported television track, including ignored commands (ignored=%s)",
    async ignored => {
      const target = status("tv", "episode", false);
      const fetch = vi.fn(async () => ({
        ...target,
        televisionAudio: { streams: [], selectedIndex: ignored ? 1 : 3 },
      }));
      const result = await waitForPlaybackState(
        target,
        next => next.televisionAudio.selectedIndex === 3,
        fetch,
        () => true,
        async () => undefined,
      );
      expect(result?.televisionAudio.selectedIndex).toBe(ignored ? undefined : 3);
      expect(fetch).toHaveBeenCalledTimes(ignored ? 12 : 1);
    },
  );

  it("rejects another session even when the title and pause state match", async () => {
    const fetch = vi.fn().mockResolvedValue(status("other", "same-title", true));
    expect(await waitForPlaybackState(status("tv", "same-title", false), true, fetch, () => true)).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("ignores a successful response if the listener left while it was in flight", async () => {
    let active = true;
    const target = status("tv", "episode", false);
    const fetch = async () => {
      active = false;
      return status("tv", "episode", true);
    };
    expect(await waitForPlaybackState(target, true, fetch, () => active)).toBeNull();
  });
});
