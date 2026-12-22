import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../App.js";
import { idleStatus, jsonResponse, registerPlayerFixture } from "../playerFixture.js";

describe("partially controllable Plex audio", () => {
  registerPlayerFixture();

  it("keeps the active TV track visible and the same headphone track selectable", async () => {
    const spanish = { index: 2, label: "Spanish", language: "spa", audioDescription: false };
    const english = { index: 1, label: "English", language: "eng", audioDescription: false };
    const status = {
      ...idleStatus,
      state: "ready",
      provider: "plex",
      sessionId: "tv",
      playbackTarget: "a".repeat(64),
      deviceName: "Plex TV",
      availableSessions: [{ id: "tv", deviceName: "Plex TV", title: "Fixture", paused: true }],
      nowPlaying: {
        id: "42",
        title: "Fixture",
        subtitle: null,
        seriesName: null,
        positionMs: 20,
        durationMs: 10000,
        paused: true,
      },
      supportsRemoteAudioSelection: true,
      televisionAudio: { selectedIndex: 2, streams: [english, { ...spanish, remoteSelectable: false }] },
      companionAudio: {
        available: true,
        reason: null,
        streamIndex: 1,
        streamTitle: "English",
        streams: [english, spanish],
      },
    };
    vi.mocked(fetch).mockImplementation(async () => jsonResponse(status));
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Audio options…" }));
    const tv = await screen.findByRole("combobox", { name: "TV audio · Plex TV" });
    expect(tv).toHaveValue("2");
    expect(tv).toHaveAccessibleDescription(/Choose tracks marked/);
    expect(within(tv).getByRole("option", { name: "Spanish · On player only" })).toBeDisabled();
    expect(within(tv).getByRole("option", { name: "English" })).toBeEnabled();
    const headphones = screen.getByRole("combobox", { name: /Headphone audio/ });
    expect(within(headphones).getByRole("option", { name: "Spanish" })).toBeEnabled();
    fireEvent.change(headphones, { target: { value: "2" } });
    expect(headphones).toHaveValue("2");
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith("/prepare"))).toBe(false);
  });
});
