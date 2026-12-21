import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App.js";

const idleStatus = {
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

const axeOptions = {
  rules: {
    "color-contrast": { enabled: false },
  },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("HearAlong app", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal("fetch", vi.fn(async () => jsonResponse(idleStatus)));
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaSession");
    Reflect.deleteProperty(navigator, "audioSession");
    Reflect.deleteProperty(document, "visibilityState");
  });

  it("exposes the product and idle state with semantic headings", async () => {
    const { container } = render(<App />);
    expect(screen.getByText("HearAlong")).toBeInTheDocument();
    expect(await screen.findByRole("heading", { name: "Nothing is playing", level: 1 })).toBeInTheDocument();
    expect(screen.getByText("Start a movie or episode on an Emby playback device.")).toBeInTheDocument();
    expect((await axe.run(container, axeOptions)).violations).toEqual([]);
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
      issues: [{ id: "a".repeat(64), title: "Example Movie 2026", reason: "Timing confidence was too low.", attempts: 1, error: false, actionPending: false }],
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
      nowPlaying: { id: "item-1", title: "Animals", subtitle: null, seriesName: null, positionMs: 1_000, durationMs: 10_000, paused: false },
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
    const pending = new Promise<Response>(accept => { resolve = accept; });
    vi.mocked(fetch).mockImplementation(async () => pending);
    picker.focus();
    fireEvent.change(picker, { target: { value: "bedroom" } });
    expect(picker).toHaveFocus();
    expect(picker).toHaveAttribute("aria-busy", "true");
    await act(async () => resolve(jsonResponse({ ...multipleSessions, sessionId: "bedroom", deviceName: "Bedroom Roku" })));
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
      nowPlaying: { id: "item-1", title: "Animals", subtitle: null, seriesName: null, positionMs: 1_000, durationMs: 10_000, paused: false },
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

    expect(await screen.findByText("Audio plays through this device. Connect headphones for private listening.")).toBeInTheDocument();
    expect(screen.getByText(/English Audio Description/)).toBeInTheDocument();
    expect(screen.queryByText("Spanish")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Audio options…" }));
    expect(screen.getByRole("combobox", { name: "TV audio · Apple TV" })).toHaveValue("1");
    expect(screen.getByRole("combobox", { name: "Headphone audio · this device" })).toHaveValue("2");
    expect(screen.getByRole("option", { name: "Spanish" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "French descriptive — Audio Description" })).toBeInTheDocument();
    expect((await axe.run(document.body, axeOptions)).violations).toEqual([]);
  });

  it("keeps one track error through successful polls and restores the confirmed track until retry", async () => {
    const streams = [{ index: 1, label: "English", language: "en", audioDescription: false },
      { index: 2, label: "Spanish", language: "es", audioDescription: false }];
    let polls = 0;
    let reject = true;
    let index = 1;
    vi.mocked(fetch).mockImplementation(async input => {
      if (String(input).includes("/prepare")) {
        if (reject) return jsonResponse({ error: "The TV rejected this track." }, 409);
        index = 2;
        return jsonResponse({ streamIndex: 2, changed: true });
      }
      polls++;
      return jsonResponse({ ...idleStatus, state: "ready", sessionId: "fixture-tv", deviceName: "Fixture TV",
        nowPlaying: { id: "movie", title: "Movie", positionMs: 500, durationMs: 12_000, paused: true },
        televisionAudio: { selectedIndex: index, streams } });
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
      nowPlaying: { id: "item-1", title: "Animals", subtitle: null, seriesName: null, positionMs: 1_000, durationMs: 10_000, paused: false },
      televisionAudio: {
        selectedIndex: 2,
        streams: [
          { index: 2, label: "Spanish", language: "spa", audioDescription: false },
        ],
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
      canPlayType() { return "probably"; }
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
      pause() { this.paused = true; }
      removeAttribute() {}
    }
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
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
    }));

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
    expect(within(dialog).getByText("Companion audio repair requested. Checking playback.")).toHaveAttribute("aria-live", "polite");
    expect(within(dialog).queryByText(/recovered/)).not.toBeInTheDocument();
  });

  it("keeps companion audio paused when the TV is paused at join", async () => {
    const pausedStatus = {
      ...idleStatus,
      state: "ready",
      sessionId: "apple-tv",
      deviceName: "Apple TV",
      availableSessions: [{ id: "apple-tv", deviceName: "Apple TV", title: "Animals", paused: true }],
      nowPlaying: { id: "item-1", title: "Animals", subtitle: null, seriesName: null, positionMs: 1_000, durationMs: 10_000, paused: true },
      televisionAudio: { selectedIndex: 1, streams: [{ index: 1, label: "English", language: "eng", audioDescription: false }] },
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
      constructor() { audioState.current = this; }
      canPlayType() { return "probably"; }
      addEventListener() {}
      removeEventListener() {}
      setAttribute() {}
      load() {}
      play() { this.paused = false; return Promise.resolve(); }
      pause() { this.paused = true; }
      removeAttribute() {}
    }
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/control")) {
        commands.push(String(JSON.parse(String(init?.body)).command));
        return new Response(null, { status: 204 });
      }
      if (url.includes("/prepare")) return new Response(JSON.stringify({ changed: false }), { status: 200 });
      return new Response(JSON.stringify(pausedStatus), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Join companion audio" }));
    await screen.findByText("Companion audio connected");

    expect(audioState.current?.paused).toBe(true);
    expect(commands).toEqual([]);
  });

  it("uses lock-screen actions for Emby and fixes background playback at normal speed", async () => {
    let televisionPaused = false;
    const readyStatus = () => ({
      ...idleStatus,
      checkedAt: new Date().toISOString(),
      state: "ready",
      sessionId: "apple-tv",
      deviceName: "Apple TV",
      availableSessions: [{ id: "apple-tv", deviceName: "Apple TV", title: "Animals", paused: televisionPaused }],
      nowPlaying: { id: "item-1", title: "Animals", subtitle: null, seriesName: null, positionMs: 1_000, durationMs: 10_000, paused: televisionPaused },
      televisionAudio: { selectedIndex: 1, streams: [{ index: 1, label: "English", language: "eng", audioDescription: false }] },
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
      constructor() { audioState.current = this; }
      canPlayType() { return "probably"; }
      addEventListener() {}
      removeEventListener() {}
      setAttribute() {}
      load() {}
      play() { this.playCalls += 1; this.paused = false; return Promise.resolve(); }
      pause() { this.paused = true; }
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
        setActionHandler(action: string, handler: (() => void) | null) { actions.set(action, handler); },
      },
    });
    Object.defineProperty(navigator, "audioSession", { configurable: true, value: testAudioSession });
    vi.stubGlobal("MediaMetadata", class { constructor(_metadata: unknown) {} });
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/control")) {
        const command = String(JSON.parse(String(init?.body)).command);
        commands.push(command);
        televisionPaused = command === "pause";
        return new Response(null, { status: 204 });
      }
      if (url.includes("/prepare")) return new Response(JSON.stringify({ changed: false }), { status: 200 });
      return new Response(JSON.stringify(readyStatus()), { status: 200, headers: { "Content-Type": "application/json" } });
    }));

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
      get src() { return this.source; }
      set src(value: string) { this.source = value; sourceUrls.push(value); }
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
      canPlayType() { return "probably"; }
      addEventListener() {}
      removeEventListener() {}
      setAttribute() {}
      load() {}
      play() { this.paused = false; return Promise.resolve(); }
      pause() { this.paused = true; }
      removeAttribute() { sourceClearCount += 1; }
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
    vi.stubGlobal("MediaMetadata", class { constructor(value: Record<string, unknown>) { metadata.push(value); } });
    vi.stubGlobal("Audio", TestAudio);
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requestUrls.push(url);
      if (url.includes("/prepare")) {
        prepareBodies.push(String(init?.body));
        return jsonResponse({ streamIndex: 1, streamTitle: "English", changed: false });
      }
      return jsonResponse(episodeStatus());
    }));

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Join companion audio" }));
    await screen.findByText("Companion audio connected");
    expect(prepareBodies).toEqual([]);

    itemId = "episode-2";
    await waitFor(() => expect(sourceUrls.some(url => url.includes("itemId=episode-2"))).toBe(true), { timeout: 3_000 });
    await screen.findByText("S01E02 · Second", {}, { timeout: 3_000 });

    expect(prepareBodies).toEqual([]);
    expect(requestUrls.some((url) => url.includes("/Sessions/Playing"))).toBe(false);
    expect(sourceClearCount).toBe(0);
    expect(sourceUrls).toHaveLength(2);
    expect(sourceUrls[0]).toContain("itemId=episode-1");
    expect(sourceUrls[1]).toContain("itemId=episode-2");
    expect(metadata.map((entry) => entry.title)).toEqual(["S01E01 · First", "S01E02 · Second"]);
    expect(metadata.at(-1)?.artist).toBe("Test Series");
    expect(metadata.at(-1)?.artwork).toEqual(expect.arrayContaining([
      expect.objectContaining({ src: "/hearalong-512.png", sizes: "512x512" }),
    ]));
  });
});
