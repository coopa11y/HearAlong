import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivePlayback, PlaybackRecoveryNotice } from "./HearAlongContent.js";
import { createRef } from "react";

describe("companion audio recovery notice", () => {
  afterEach(cleanup);

  it("offers resume without stealing focus or repeating the playback announcement", () => {
    const repairPlayback = vi.fn(async () => undefined);
    render(
      <PlaybackRecoveryNotice
        hearAlong={{ resumeRequired: true, repairPlayback } as never}
        returnFocusRef={createRef()}
      />,
    );

    const resume = screen.getByRole("button", { name: "Resume headphone audio" });
    expect(resume).not.toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(resume);
    expect(repairPlayback).toHaveBeenCalledOnce();
  });

  it.each([false, true])("keeps or restores focus after a keyboard resume (moved=%s)", moved => {
    const repairPlayback = vi.fn(async () => undefined);
    const returnFocusRef = createRef<HTMLButtonElement>();
    const view = (resumeRequired: boolean, recovering = false) => (
      <>
        <PlaybackRecoveryNotice
          hearAlong={{ resumeRequired, recovering, repairPlayback } as never}
          returnFocusRef={returnFocusRef}
        />
        <button>Browse</button>
        <button ref={returnFocusRef}>Audio options</button>
      </>
    );
    const { rerender } = render(view(true));
    screen.getByRole("button", { name: "Resume headphone audio" }).focus();
    fireEvent.click(screen.getByRole("button", { name: "Resume headphone audio" }));
    rerender(view(true, true));
    const resume = screen.getByRole("button", { name: "Resume headphone audio" });
    expect(resume).toHaveFocus();
    expect(resume).toHaveAttribute("aria-busy", "true");
    fireEvent.click(resume);
    expect(repairPlayback).toHaveBeenCalledOnce();
    if (moved) screen.getByRole("button", { name: "Browse" }).focus();
    rerender(view(false));
    expect(screen.getByRole("button", { name: moved ? "Browse" : "Audio options" })).toHaveFocus();
  });
});

describe("primary playback controls", () => {
  afterEach(cleanup);

  it("reports the outstanding TV command until the request settles without activating a duplicate", async () => {
    let resolve!: () => void;
    const result = new Promise<void>(done => {
      resolve = done;
    });
    const toggle = vi.fn(() => result);
    const view = (paused: boolean) => (
      <ActivePlayback
        playing={{ paused, title: "Demo program" } as never}
        hearAlong={
          {
            joined: true,
            driftMs: 0,
            toggleTvPlayback: toggle,
            status: {
              companionAudio: { available: true, streams: [] },
              televisionAudio: { streams: [] },
            },
          } as never
        }
        onOpenAudioOptions={() => undefined}
        audioOptionsButtonRef={createRef()}
      />
    );
    const { rerender } = render(view(false));
    const pause = screen.getByRole("button", { name: "Pause TV" });
    pause.focus();
    fireEvent.click(pause);
    expect(pause).toHaveAttribute("aria-busy", "true");
    fireEvent.click(pause);
    rerender(view(true));
    expect(screen.getByRole("button", { name: "Pause TV" })).toHaveFocus();
    expect(toggle).toHaveBeenCalledOnce();
    await act(() => resolve());
    const resume = screen.getByRole("button", { name: "Resume TV" });
    expect(resume).toHaveFocus();
    expect(resume).not.toHaveAttribute("aria-busy");
  });
});
