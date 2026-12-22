import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { idleStatus, jsonResponse, registerPlayerFixture } from "./playerFixture.js";

describe("App Joining", () => {
  registerPlayerFixture();

  it("keeps one track error through successful polls and restores the confirmed track until retry", async () => {
    const streams = [
      { index: 1, label: "English", language: "en", audioDescription: false },
      { index: 2, label: "Spanish", language: "es", audioDescription: false },
    ];
    let polls = 0;
    let reject = true;
    let index = 1;
    const playbackTarget = "a".repeat(64);
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (String(input).includes("/prepare")) {
        expect(JSON.parse(String(init?.body))).toEqual({ streamIndex: 2, playbackTarget });
        if (reject) return jsonResponse({ error: "The TV rejected this track." }, 409);
        index = 2;
        return jsonResponse({ streamIndex: 2, changed: true });
      }
      polls++;
      return jsonResponse({
        ...idleStatus,
        state: "ready",
        sessionId: "fixture-tv",
        deviceName: "Fixture TV",
        playbackTarget,
        nowPlaying: { id: "movie", title: "Movie", positionMs: 500, durationMs: 12_000, paused: true },
        televisionAudio: { selectedIndex: index, streams },
      });
    });
    render(<App nextEpisodePreference="always" />);
    fireEvent.click(await screen.findByRole("button", { name: "Audio options…" }));
    const picker = screen.getByRole("combobox", { name: "TV audio · Fixture TV" });
    picker.focus();
    fireEvent.change(picker, { target: { value: "2" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("The TV rejected this track.");
    const beforePolls = polls;
    await waitFor(() => expect(polls).toBeGreaterThan(beforePolls + 1), { timeout: 5000 });
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(picker).toHaveFocus();
    expect(picker).toHaveValue("1");
    reject = false;
    fireEvent.change(picker, { target: { value: "2" } });
    await waitFor(() => expect(picker).toHaveValue("2"));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Timing adjustment" }));
    fireEvent.click(screen.getByRole("button", { name: "Companion audio earlier" }));
    expect(screen.getByText("Headphone audio 100 ms earlier")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Companion audio later" }));
    expect(screen.getByText("No timing adjustment")).toBeInTheDocument();
  });

  it("starts phone audio from the Join tap without touching Spanish-only TV audio", async () => {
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
        selectedIndex: 2,
        streams: [{ index: 2, label: "Spanish", language: "spa", audioDescription: false }],
      },
      companionAudio: {
        available: true,
        reason: null,
        streamIndex: 2,
        streamTitle: "English Audio Description",
        streams: [{ index: 2, label: "English Audio Description", language: "eng", audioDescription: true }],
      },
    };
    const order: string[] = [];
    let playCalls = 0;
    class TestAudio {
      src = "";
      preload = "";
      autoplay = false;
      muted = false;
      volume = 1;
      playbackRate = 1;
      playCalls = 0;
      paused = true;
      currentTime = 0;
      readyState = 1;
      duration = 10_000;
      buffered = { length: 1, start: () => 0, end: () => 100 };
      canPlayType() {
        return "probably";
      }
      addEventListener() {}
      removeEventListener() {}
      load() {}
      play() {
        order.push("phone-play");
        playCalls += 1;
        this.paused = false;
        if (playCalls === 1) return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      removeAttribute() {}
    }
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes("/prepare")) {
          order.push("emby-prepare");
          return new Response(JSON.stringify({ streamIndex: 1, streamTitle: "English", changed: true }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify(readyStatus), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Join companion audio" }));

    const listeningStatus = await screen.findByText("Companion audio connected");
    expect(order[0]).toBe("phone-play");
    expect(order).not.toContain("emby-prepare");
    expect(screen.getByText(/Spanish/)).toBeVisible();
    expect(playCalls).toBeGreaterThan(1);
    expect(listeningStatus).toHaveAttribute("role", "status");
    expect(listeningStatus.closest("section")).not.toHaveAttribute("aria-live");

    fireEvent.click(screen.getByRole("button", { name: "Audio options…" }));
    const dialog = screen.getByRole("dialog", { name: "Audio options" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Repair companion audio" }));
    expect(within(dialog).getByText("Companion audio repair requested. Checking playback.")).toHaveAttribute(
      "aria-live",
      "polite",
    );
    expect(within(dialog).queryByText(/recovered/)).not.toBeInTheDocument();
  });

  it("keeps companion audio paused when the TV is paused at join", async () => {
    const pausedStatus = {
      ...idleStatus,
      state: "ready",
      sessionId: "apple-tv",
      deviceName: "Apple TV",
      availableSessions: [{ id: "apple-tv", deviceName: "Apple TV", title: "Animals", paused: true }],
      nowPlaying: {
        id: "item-1",
        title: "Animals",
        subtitle: null,
        seriesName: null,
        positionMs: 1_000,
        durationMs: 10_000,
        paused: true,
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
        streams: [{ index: 2, label: "English Audio Description", language: "eng", audioDescription: true }],
      },
    };
    const audioState: { current: TestAudio | null } = { current: null };
    const commands: string[] = [];
    class TestAudio {
      src = "";
      preload = "";
      autoplay = false;
      muted = false;
      volume = 1;
      playbackRate = 1;
      paused = true;
      currentTime = 0;
      readyState = 1;
      duration = 10;
      buffered = { length: 1, start: () => 0, end: () => 10 };
      constructor() {
        audioState.current = this;
      }
      canPlayType() {
        return "probably";
      }
      addEventListener() {}
      removeEventListener() {}
      setAttribute() {}
      load() {}
      play() {
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      removeAttribute() {}
    }
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/control")) {
          commands.push(String(JSON.parse(String(init?.body)).command));
          return new Response(null, { status: 204 });
        }
        if (url.includes("/prepare")) return new Response(JSON.stringify({ changed: false }), { status: 200 });
        return new Response(JSON.stringify(pausedStatus), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Join companion audio" }));
    await screen.findByText("Companion audio connected");

    expect(audioState.current?.paused).toBe(true);
    expect(commands).toEqual([]);
  });
});
