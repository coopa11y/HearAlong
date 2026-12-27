import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";

export const idleStatus = {
  state: "idle",
  sessionId: null,
  deviceName: null,
  availableSessions: [],
  nowPlaying: null,
  televisionAudio: { selectedIndex: null, streams: [] },
  companionAudio: {
    available: false,
    reason: "Start a movie or episode on an Emby playback device.",
    streamIndex: null,
    streamTitle: null,
    streams: [],
  },
  checkedAt: "2026-11-22T00:00:00.000Z",
};

export const axeOptions = {
  rules: {
    "color-contrast": { enabled: false },
  },
};

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

export function registerPlayerFixture() {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(idleStatus)),
    );
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaSession");
    Reflect.deleteProperty(navigator, "audioSession");
    Reflect.deleteProperty(document, "visibilityState");
  });
}
