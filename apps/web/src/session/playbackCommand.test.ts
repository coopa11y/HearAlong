import type { SessionStatus } from "@hearalong/shared";
import { describe, expect, it, vi } from "vitest";
import { waitForPlaybackState } from "./playbackCommand.js";

const status = (sessionId: string, itemId: string, paused: boolean) =>
  ({ sessionId, nowPlaying: { id: itemId, paused } }) as SessionStatus;

describe("playback command confirmation", () => {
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
