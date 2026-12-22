import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { idleStatus, axeOptions, jsonResponse, registerPlayerFixture } from "./playerFixture.js";

describe("HearAlong app", () => {
  registerPlayerFixture();

  it("exposes the product and idle state with semantic headings", async () => {
    const { container } = render(<App />);
    expect(screen.getByText("HearAlong")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Nothing is playing", level: 1 })).toBeInTheDocument();
    expect(screen.getByText("Start a movie or episode on an Emby playback device.")).toBeInTheDocument();
    expect((await axe.run(container, axeOptions)).violations).toEqual([]);
  });

  it("explains disabled listener access instead of prompting playback", async () => {
    const reason = "Your linked Emby profile is disabled. Ask an administrator to re-enable it.";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({
          ...idleStatus,
          state: "unavailable",
          companionAudio: { ...idleStatus.companionAudio, reason },
        }),
      ),
    );
    render(<App accountId="listener" canControl={false} nextEpisodePreference="always" />);
    expect(await screen.findByRole("heading", { name: "Playback access unavailable" })).toBeVisible();
    expect(screen.getByText(reason)).toBeVisible();
    expect(screen.queryByText("Nothing is playing")).toBeNull();
  });

  it("opens the full settings workspace", async () => {
    const onOpenSettings = vi.fn();
    render(<App onOpenSettings={onOpenSettings} />);
    const trigger = screen.getByRole("button", { name: "Settings" });
    fireEvent.click(trigger);
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("shows preparation attention only when needed and queues a repair", async () => {
    const preparation = {
      available: true,
      configuredPairs: 2,
      ready: 7,
      reviewRequired: 1,
      errors: 0,
      lastCycle: "2026-11-24T12:00:00.000Z",
      message: "1 item needs preparation review.",
      issues: [
        {
          id: "a".repeat(64),
          title: "Example Movie 2026",
          reason: "Timing confidence was too low.",
          attempts: 1,
          error: false,
          actionPending: false,
        },
      ],
    };
    const onRetry = vi.fn(async () => undefined);

    const { container } = render(<App preparationStatus={preparation} onRetryPreparation={onRetry} />);
    const attention = await screen.findByRole("button", { name: "Companion preparation needs attention: 1 item" });
    expect(screen.queryByText("Example Movie 2026")).not.toBeInTheDocument();
    fireEvent.click(attention);
    expect(screen.getByRole("heading", { name: "Companion preparation" })).toBeInTheDocument();
    expect(screen.getByText("Timing confidence was too low.")).toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "Companion preparation" });
    expect(within(dialog).getByRole("button", { name: "Close" })).toHaveFocus();
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry preparation: Example Movie 2026" }));
    expect(await screen.findByText(/Retry queued for/)).toHaveAttribute("role", "status");
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    expect(attention).toHaveFocus();
    expect(onRetry).toHaveBeenCalledWith("a".repeat(64));
    expect((await axe.run(container, axeOptions)).violations).toEqual([]);
  });

  it("offers an accessible device selector when multiple sessions are active", async () => {
    const multipleSessions = {
      ...idleStatus,
      state: "ready",
      sessionId: "living-room",
      deviceName: "Living Room TV",
      availableSessions: [
        { id: "living-room", deviceName: "Living Room TV", title: "Animals", paused: false },
        { id: "bedroom", deviceName: "Bedroom Roku", title: "Lioness", paused: true },
      ],
      nowPlaying: {
        id: "item-1",
        title: "Animals",
        subtitle: null,
        seriesName: null,
        positionMs: 1_000,
        durationMs: 10_000,
        paused: false,
      },
      televisionAudio: {
        selectedIndex: 1,
        streams: [
          { index: 1, label: "English", language: "eng", audioDescription: false },
          { index: 2, label: "Spanish", language: "spa", audioDescription: false },
        ],
      },
      companionAudio: {
        available: true,
        reason: null,
        streamIndex: 3,
        streamTitle: "English Audio Description",
        streams: [{ index: 3, label: "English Audio Description", language: "eng", audioDescription: true }],
      },
    };
    vi.mocked(fetch).mockImplementation(async () => jsonResponse(multipleSessions));

    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Audio options…" }));
    const picker = await screen.findByRole("combobox", { name: "Playback device" });
    expect(picker).toHaveValue("living-room");
    expect(screen.getByRole("option", { name: "Bedroom Roku — Lioness (paused)" })).toBeInTheDocument();
    expect((await axe.run(document.body, axeOptions)).violations).toEqual([]);
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>(accept => {
      resolve = accept;
    });
    vi.mocked(fetch).mockImplementation(async () => pending);
    picker.focus();
    fireEvent.change(picker, { target: { value: "bedroom" } });
    expect(picker).toHaveFocus();
    expect(picker).toHaveAttribute("aria-busy", "true");
    await act(async () =>
      resolve(jsonResponse({ ...multipleSessions, sessionId: "bedroom", deviceName: "Bedroom Roku" })),
    );
    expect(picker).toHaveFocus();
    expect(picker).toHaveValue("bedroom");
    expect(picker).not.toHaveAttribute("aria-busy");
    vi.mocked(fetch).mockImplementation(async () => jsonResponse({ ...multipleSessions, sessionId: "bedroom" }));
    fireEvent.change(picker, { target: { value: "living-room" } });
    expect(await within(screen.getByRole("dialog")).findByText(/That playback device is unavailable/)).toBeVisible();
    expect(picker).toHaveFocus();
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Nothing is playing" })).toHaveFocus());
  });

  it("explains that companion audio can use the phone speaker", async () => {
    const readyStatus = {
      ...idleStatus,
      state: "ready",
      sessionId: "apple-tv",
      deviceName: "Apple TV",
      availableSessions: [{ id: "apple-tv", deviceName: "Apple TV", title: "Animals", paused: false }],
      nowPlaying: {
        id: "item-1",
        title: "Animals",
        subtitle: null,
        seriesName: null,
        positionMs: 1_000,
        durationMs: 10_000,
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
        streamTitle: "English Audio Description",
        streams: [
          { index: 2, label: "English Audio Description", language: "eng", audioDescription: true },
          { index: 3, label: "Spanish", language: "spa", audioDescription: false },
          { index: 4, label: "French descriptive", language: "fra", audioDescription: true },
        ],
      },
    };
    vi.mocked(fetch).mockImplementation(async () => jsonResponse(readyStatus));

    render(<App />);

    expect(
      await screen.findByText("Audio plays through this device. Connect headphones for private listening."),
    ).toBeInTheDocument();
    expect(screen.getByText(/English Audio Description/)).toBeInTheDocument();
    expect(screen.queryByText("Spanish")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Audio options…" }));
    expect(screen.getByRole("combobox", { name: "TV audio · Apple TV" })).toHaveValue("1");
    expect(screen.getByRole("combobox", { name: "Headphone audio · this device" })).toHaveValue("2");
    expect(screen.getByRole("option", { name: "Spanish" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "French descriptive — Audio Description" })).toBeInTheDocument();
    expect((await axe.run(document.body, axeOptions)).violations).toEqual([]);
  });
});
