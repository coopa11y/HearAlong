import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "./App.js";
import { idleStatus, jsonResponse, registerPlayerFixture } from "./playerFixture.js";

describe("App Media Session", () => {
  registerPlayerFixture();

  it("uses lock-screen actions for Emby and fixes background playback at normal speed", async () => {
    let televisionPaused = false;
    const playbackTarget = "a".repeat(64);
    const readyStatus = () => ({
      ...idleStatus,
      checkedAt: new Date().toISOString(),
      state: "ready",
      sessionId: "apple-tv",
      playbackTarget,
      deviceName: "Apple TV",
      availableSessions: [{ id: "apple-tv", deviceName: "Apple TV", title: "Animals", paused: televisionPaused }],
      nowPlaying: {
        id: "item-1",
        title: "Animals",
        subtitle: null,
        seriesName: null,
        positionMs: 1_000,
        durationMs: 10_000,
        paused: televisionPaused,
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
    });
    const actions = new Map<string, (() => void) | null>();
    const commands: string[] = [];
    const audioState: { current: TestAudio | null } = { current: null };
    class TestAudio {
      src = "";
      preload = "";
      autoplay = false;
      muted = false;
      volume = 1;
      playbackRate = 1;
      playCalls = 0;
      paused = true;
      currentTime = 1;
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
        this.playCalls += 1;
        this.paused = false;
        return Promise.resolve();
      }
      pause() {
        this.paused = true;
      }
      removeAttribute() {}
    }
    class TestAudioSession extends EventTarget {
      type = "auto";
      state: "active" | "inactive" | "interrupted" = "active";
      changeState(state: "active" | "inactive" | "interrupted") {
        this.state = state;
        this.dispatchEvent(new Event("statechange"));
      }
    }
    const testAudioSession = new TestAudioSession();
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: {
        metadata: null,
        playbackState: "none",
        setPositionState() {},
        setActionHandler(action: string, handler: (() => void) | null) {
          actions.set(action, handler);
        },
      },
    });
    Object.defineProperty(navigator, "audioSession", { configurable: true, value: testAudioSession });
    vi.stubGlobal(
      "MediaMetadata",
      class {
        constructor(_metadata: unknown) {}
      },
    );
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/control")) {
          const selection = JSON.parse(String(init?.body));
          expect(selection.playbackTarget).toBe(playbackTarget);
          const command = String(selection.command);
          commands.push(command);
          televisionPaused = command === "pause";
          return new Response(null, { status: 204 });
        }
        if (url.includes("/prepare")) return new Response(JSON.stringify({ changed: false }), { status: 200 });
        return new Response(JSON.stringify(readyStatus()), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Join companion audio" }));
    await screen.findByText("Companion audio connected");
    expect(commands).toEqual([]);

    await waitFor(() => expect(actions.get("pause")).toBeTypeOf("function"));
    const pause = actions.get("pause");
    const resume = actions.get("play");
    expect(pause).toBeTypeOf("function");
    expect(resume).toBeTypeOf("function");
    await act(async () => pause?.());
    await waitFor(() => expect(commands).toEqual(["pause"]));
    // Wait for Emby's confirmed pause, not just the immediate local pause.
    await waitFor(() => expect(navigator.mediaSession.playbackState).toBe("paused"));
    expect(audioState.current?.paused).toBe(true);
    const callsBeforePlayAction = audioState.current?.playCalls ?? 0;
    await act(async () => resume?.());
    await waitFor(() => expect(commands).toEqual(["pause", "unpause"]));
    await waitFor(() => expect(navigator.mediaSession.playbackState).toBe("playing"));
    expect(audioState.current?.playCalls).toBeGreaterThan(callsBeforePlayAction);
    expect(audioState.current?.paused).toBe(false);

    if (audioState.current) audioState.current.playbackRate = 1.02;
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    fireEvent(document, new Event("visibilitychange"));
    expect(audioState.current?.playbackRate).toBe(1);

    if (audioState.current) audioState.current.playbackRate = 1.02;
    act(() => testAudioSession.changeState("interrupted"));
    expect(audioState.current?.playbackRate).toBe(1);
    expect(screen.getByText("Headphone audio interrupted by this device")).toBeVisible();
    expect(screen.queryByText("In sync")).not.toBeInTheDocument();
  });

  it("follows the selected Emby session into the next episode without creating a second watch session", async () => {
    let itemId = "episode-1";
    let sourceClearCount = 0;
    const sourceUrls: string[] = [];
    const requestUrls: string[] = [];
    const prepareBodies: string[] = [];
    const metadata: Array<Record<string, unknown>> = [];
    const episodeStatus = () => ({
      ...idleStatus,
      state: "ready",
      sessionId: "living-room",
      deviceName: "Living Room TV",
      availableSessions: [{ id: "living-room", deviceName: "Living Room TV", title: "Test Series", paused: false }],
      nowPlaying: {
        id: itemId,
        title: "Test Series",
        subtitle: itemId === "episode-1" ? "S01E01 · First" : "S01E02 · Second",
        seriesName: "Test Series",
        positionMs: itemId === "episode-1" ? 1_000 : 5_000,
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
        streamTitle: "English Audio Description",
        streams: [{ index: 2, label: "English Audio Description", language: "eng", audioDescription: true }],
      },
    });
    class TestAudio {
      private source = "";
      get src() {
        return this.source;
      }
      set src(value: string) {
        this.source = value;
        sourceUrls.push(value);
      }
      preload = "";
      autoplay = false;
      muted = false;
      volume = 1;
      playbackRate = 1;
      paused = true;
      currentTime = 0;
      readyState = 1;
      duration = 60;
      buffered = { length: 1, start: () => 0, end: () => 60 };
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
      removeAttribute() {
        sourceClearCount += 1;
      }
    }
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: {
        metadata: null,
        playbackState: "none",
        setPositionState() {},
        setActionHandler() {},
      },
    });
    vi.stubGlobal(
      "MediaMetadata",
      class {
        constructor(value: Record<string, unknown>) {
          metadata.push(value);
        }
      },
    );
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        requestUrls.push(url);
        if (url.includes("/prepare")) {
          prepareBodies.push(String(init?.body));
          return jsonResponse({ streamIndex: 1, streamTitle: "English", changed: false });
        }
        return jsonResponse(episodeStatus());
      }),
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Join companion audio" }));
    await screen.findByText("Companion audio connected");
    expect(prepareBodies).toEqual([]);

    itemId = "episode-2";
    await waitFor(() => expect(sourceUrls.some(url => url.includes("itemId=episode-2"))).toBe(true), {
      timeout: 3_000,
    });
    await screen.findByText("S01E02 · Second", {}, { timeout: 3_000 });

    expect(prepareBodies).toEqual([]);
    expect(requestUrls.some(url => url.includes("/Sessions/Playing"))).toBe(false);
    expect(sourceClearCount).toBe(0);
    expect(sourceUrls).toHaveLength(2);
    expect(sourceUrls[0]).toContain("itemId=episode-1");
    expect(sourceUrls[1]).toContain("itemId=episode-2");
    expect(metadata.map(entry => entry.title)).toEqual(["S01E01 · First", "S01E02 · Second"]);
    expect(metadata.at(-1)?.artist).toBe("Test Series");
    expect(metadata.at(-1)?.artwork).toEqual(
      expect.arrayContaining([expect.objectContaining({ src: "/hearalong-512.png", sizes: "512x512" })]),
    );
  });
});
