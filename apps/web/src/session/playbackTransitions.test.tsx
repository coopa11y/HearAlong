import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../App.js";

const ready = {
  state: "ready",
  sessionId: "receiver",
  playbackTarget: "a".repeat(64),
  deviceName: "Receiver",
  availableSessions: [{ id: "receiver", deviceName: "Receiver", title: "Prairie", paused: false }],
  nowPlaying: { id: "movie", title: "Prairie", positionMs: 1_000, durationMs: 60_000, paused: false },
  televisionAudio: { selectedIndex: 1, streams: [] },
  companionAudio: {
    available: true,
    streamIndex: 2,
    streamTitle: "Spanish",
    streams: [
      { index: 2, label: "Spanish", language: "es", audioDescription: false },
      { index: 4, label: "Commentary", language: "en", audioDescription: false },
    ],
  },
};

class TestAudio extends EventTarget {
  src = "";
  playbackRate = 1;
  paused = true;
  currentTime = 0;
  readyState = 4;
  duration = 60;
  rejectCommentary = false;
  blocked = false;
  buffered = { length: 1, start: () => 0, end: () => 60 };
  canPlayType() {
    return "probably";
  }
  load() {}
  async play() {
    if (this.blocked || (this.rejectCommentary && this.src.includes("streamIndex=4"))) {
      throw new DOMException("Playback requires a gesture", "NotAllowedError");
    }
    this.paused = false;
  }
  pause() {
    this.paused = true;
  }
  removeAttribute() {
    this.src = "";
  }
}

describe("headphone source transitions", () => {
  let audio: TestAudio;
  const samples = { current: () => Response.json(ready) };
  beforeEach(() => {
    localStorage.clear();
    samples.current = () => Response.json(ready);
    audio = new TestAudio();
    vi.stubGlobal(
      "Audio",
      class {
        constructor() {
          return audio;
        }
      },
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => samples.current()),
    );
    vi.stubGlobal(
      "MediaMetadata",
      class {
        constructor(data: object) {
          Object.assign(this, data);
        }
      },
    );
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: { setActionHandler() {}, setPositionState() {}, metadata: null, playbackState: "none" },
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaSession");
  });

  async function join() {
    const state = vi.fn();
    render(<App nextEpisodePreference="ask" onListeningChange={state} />);
    const button = await screen.findByRole("button", { name: "Join companion audio" });
    button.focus();
    fireEvent.click(button);
    return state;
  }

  it("keeps the only replacement device selectable after the switch completes", async () => {
    localStorage.setItem("hearalong-session-id", "missing");
    vi.mocked(fetch).mockImplementation(async input => {
      if (String(input).includes("sessionId=receiver")) return Response.json(ready);
      return Response.json({
        ...ready,
        state: "idle",
        sessionId: null,
        nowPlaying: null,
        companionAudio: { available: false, streams: [], streamIndex: null, reason: "Select a device." },
      });
    });
    render(<App nextEpisodePreference="always" />);
    fireEvent.click(await screen.findByRole("button", { name: "Audio options…" }));
    const picker = screen.getByRole("combobox", { name: "Playback device" });
    picker.focus();
    fireEvent.change(picker, { target: { value: "receiver" } });
    await screen.findByText("Playback device: Receiver");
    expect(picker).toHaveFocus();
    expect(picker).toHaveValue("receiver");
    fireEvent.click(screen.getByRole("button", { name: "Timing adjustment" }));
    fireEvent.click(screen.getByRole("button", { name: "Companion audio earlier" }));
    const reset = screen.getByRole("button", { name: "Reset timing" });
    reset.focus();
    fireEvent.click(reset);
    expect(reset).toHaveFocus();
    expect(reset).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("No timing adjustment")).toBeVisible();
  });

  it.each([
    [409, "Playback changed. Refresh HearAlong and check the current title before trying to pause again."],
    [404, "The player did not accept the pause request. Check the selected playback device and use its remote."],
    [403, "TV control access ended. Sign in again or ask an administrator to check playback access."],
    [503, "The server could not confirm the pause request. Check the TV before using its remote."],
  ] as const)("restores headphones and explains a failed TV pause (%i)", async (status, message) => {
    await join();
    const button = await screen.findByRole("button", { name: "Pause TV" });
    vi.mocked(fetch).mockImplementation(async input =>
      String(input).endsWith("/control") ? Response.json({ error: "Rejected" }, { status }) : Response.json(ready),
    );
    fireEvent.click(button);
    expect(audio.paused).toBe(true);
    await waitFor(() => expect(button).not.toHaveAttribute("aria-busy"));
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(audio.paused).toBe(false);
  });

  it("offers local resume when a confirmed TV resume needs a new headphone gesture", async () => {
    samples.current = () => Response.json({ ...ready, nowPlaying: { ...ready.nowPlaying, paused: true } });
    await join();
    const button = await screen.findByRole("button", { name: "Resume TV" });
    audio.blocked = true;
    samples.current = () => Response.json(ready);
    fireEvent.click(button);
    expect(await screen.findByRole("button", { name: "Resume headphone audio" })).toBeVisible();
    expect(audio.paused).toBe(true);
  });

  it("uses a TV pause and seek reported while the requested track is loading", async () => {
    await join();
    await screen.findByRole("button", { name: "Stop headphone audio" });
    fireEvent.click(screen.getByRole("button", { name: "Audio options…" }));
    const tracks = screen.getByRole("combobox", { name: /Headphone audio/ });
    audio.readyState = 0;
    fireEvent.change(tracks, { target: { value: "4" } });
    expect(tracks).toHaveValue("2");
    samples.current = () =>
      Response.json({ ...ready, nowPlaying: { ...ready.nowPlaying, paused: true, positionMs: 14_000 } });
    await screen.findByText(/Receiver · Paused/, {}, { timeout: 2_500 });
    audio.readyState = 4;
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
    });
    await waitFor(() => expect(tracks).toHaveValue("4"));
    expect(audio.paused).toBe(true);
    expect(audio.currentTime).toBeCloseTo(14);
  });

  it("pins the joined file and prompts a rejoin only when that file is replaced", async () => {
    let replacement = 0;
    samples.current = () =>
      Response.json({
        ...ready,
        deviceName: replacement ? "Updated receiver" : "Receiver",
        companionAudio: {
          ...ready.companionAudio,
          streams: ready.companionAudio.streams.map(track => ({
            ...track,
            generation: track.index === replacement ? "new" : "original",
          })),
        },
      });
    const state = await join();
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("listening"));
    expect(audio.src).toContain("generation=original");
    replacement = 4;
    await screen.findByText(/Updated receiver · Playing/, {}, { timeout: 2500 });
    expect(state).toHaveBeenLastCalledWith("listening");
    expect(audio.src).toContain("generation=original");
    replacement = 2;
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("idle"), { timeout: 2_500 });
    expect(audio.src).toBe("");
    expect(screen.getByRole("alert")).toHaveTextContent("The headphone audio file changed");
  });

  it.each(["track", "permission"])("releases the player when the server withdraws the %s", async reason => {
    const state = await join();
    expect(await screen.findByRole("button", { name: "Stop headphone audio" })).toHaveFocus();
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("listening"));
    expect(audio.paused).toBe(false);
    samples.current = () =>
      reason === "permission"
        ? Response.json({}, { status: 403 })
        : Response.json({
            ...ready,
            companionAudio: { ...ready.companionAudio, available: false, reason: "Track removed." },
          });
    // The audio element is cleared before React publishes the idle state.
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("idle"), { timeout: 2_500 });
    expect(audio.src).toBe("");
    expect(audio.paused).toBe(true);
    expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
    expect(vi.mocked(fetch).mock.calls.every(([url]) => !String(url).includes("/control"))).toBe(true);
  });

  it("keeps cancel usable and ignores a late load or track selection during Join", async () => {
    audio.readyState = 0;
    await join();
    fireEvent.click(screen.getByRole("button", { name: "Audio options…" }));
    const dialog = within(screen.getByRole("dialog"));
    const tracks = dialog.getByRole("combobox", { name: /Headphone audio/ });
    expect(tracks).toHaveAccessibleDescription(/Track choices will be available/);
    fireEvent.change(tracks, { target: { value: "4" } });
    expect(tracks).toHaveValue("2");
    expect(audio.src).toContain("streamIndex=2");
    fireEvent.click(dialog.getByRole("button", { name: "Cancel connecting headphones" }));
    audio.readyState = 4;
    await act(async () => {
      audio.dispatchEvent(new Event("loadedmetadata"));
    });
    expect(audio.paused).toBe(true);
    expect(audio.src).toBe("");
    expect(screen.getByRole("button", { name: "Audio options…" })).toHaveFocus();
    expect(screen.getByRole("button", { name: "Join companion audio" })).toBeVisible();
  });

  it("restores a failed headphone change and publishes only confirmed metadata", async () => {
    await join();
    await screen.findByRole("button", { name: "Stop headphone audio" });
    fireEvent.click(screen.getByRole("button", { name: "Audio options…" }));
    const tracks = screen.getByRole("combobox", { name: /Headphone audio/ });
    tracks.focus();
    audio.rejectCommentary = true;
    fireEvent.change(tracks, { target: { value: "4" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("restored the previous track");
    expect(tracks).toHaveFocus();
    expect(tracks).toHaveValue("2");
    expect(audio.src).toContain("streamIndex=2");
    expect(navigator.mediaSession.metadata?.album).toBe("Spanish");
    audio.rejectCommentary = false;
    fireEvent.change(tracks, { target: { value: "4" } });
    await waitFor(() => expect(tracks).toHaveValue("4"));
    expect(audio.src).toContain("streamIndex=4");
    expect(navigator.mediaSession.metadata?.album).toBe("Commentary");
  });

  it("publishes an interruption without moving focus, then clears it on Stop", async () => {
    const state = await join();
    const stop = await screen.findByRole("button", { name: "Stop headphone audio" });
    // The stop control can render before the joined listeners have attached.
    // Simulate a paused player that the browser will not let us restart.
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("listening"));
    expect(stop).toHaveFocus();
    audio.pause();
    audio.blocked = true;
    const resume = vi.spyOn(audio, "play");
    await act(async () => {
      fireEvent(window, new Event("online"));
    });
    await screen.findByRole("button", { name: "Resume headphone audio" });
    expect(resume).toHaveBeenCalled();
    expect(state).toHaveBeenLastCalledWith("interrupted");
    expect(stop).toHaveFocus();
    fireEvent.click(stop);
    expect(state).toHaveBeenLastCalledWith("idle");
    expect(screen.queryByRole("button", { name: "Resume headphone audio" })).not.toBeInTheDocument();
    audio.blocked = false;
    fireEvent.click(screen.getByRole("button", { name: "Join companion audio" }));
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("listening"));
  });

  it("does not let a late recovery response restart audio after Stop", async () => {
    const state = await join();
    const stop = await screen.findByRole("button", { name: "Stop headphone audio" });
    fireEvent.click(screen.getByRole("button", { name: "Audio options…" }));
    const dialog = within(screen.getByRole("dialog"));
    let release!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => {
      release = resolve;
    });
    const recoveryRequest = vi.fn(() => pending);
    vi.mocked(fetch).mockImplementationOnce(recoveryRequest);
    // Explicit repair runs independently of visibility, connectivity and the
    // periodic poll. Stop only after the repair has a real request in flight.
    await act(async () => {
      fireEvent.click(dialog.getByRole("button", { name: "Repair companion audio" }));
    });
    expect(recoveryRequest).toHaveBeenCalledOnce();
    expect(state).toHaveBeenLastCalledWith("resuming");
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    stop.focus();
    fireEvent.click(stop);
    expect(audio.src).toBe("");
    await act(async () => release(Response.json(ready)));
    expect(audio.paused).toBe(true);
    expect(audio.src).toBe("");
    expect(state).toHaveBeenLastCalledWith("idle");
    expect(screen.getByRole("button", { name: "Join companion audio" })).toHaveFocus();
  });

  it("rebuilds a source when the same title returns, without claiming sync until time advances", async () => {
    const state = await join();
    await screen.findByRole("button", { name: "Stop headphone audio" });
    samples.current = () =>
      Response.json({
        ...ready,
        sessionId: null,
        nowPlaying: null,
        availableSessions: [],
        companionAudio: { ...ready.companionAudio, available: false, streams: [] },
      });
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("waiting"), { timeout: 2_500 });
    expect(audio.paused).toBe(true);
    expect(screen.getByRole("button", { name: "Stop headphone audio" })).toBeVisible();
    samples.current = () => Response.json(ready);
    await waitFor(() => expect(state).toHaveBeenLastCalledWith("listening"), { timeout: 2_500 });
    expect(audio.paused).toBe(false);
    expect(screen.queryByText("In sync")).not.toBeInTheDocument();
    expect(screen.getByText("Adjusting synchronization")).toBeVisible();
    expect(vi.mocked(fetch).mock.calls.every(([url]) => !String(url).includes("/control"))).toBe(true);
  });
});
