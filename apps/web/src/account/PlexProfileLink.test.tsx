import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { PlexLinkStatus } from "@hearalong/shared";
import { afterEach, expect, it, vi } from "vitest";
import { setupApi } from "../api/setupApi.js";
import { PlexProfileLink } from "./PlexProfileLink.js";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("discards a late verification after the profile fields are removed", async () => {
  vi.spyOn(setupApi, "startPlexLink").mockResolvedValue({
    challenge: "fixture",
    url: "https://app.plex.tv/auth#?code=demo",
  });
  let resolve!: (status: PlexLinkStatus) => void;
  const result = new Promise<PlexLinkStatus>(done => {
    resolve = done;
  });
  const check = vi.spyOn(setupApi, "checkPlexLink").mockReturnValue(result);
  const verified = vi.fn();
  const view = render(<PlexProfileLink listenerId="fixture-listener" onVerified={verified} />);
  fireEvent.click(screen.getByRole("button", { name: "Prepare Plex sign-in" }));
  fireEvent.click(await screen.findByRole("button", { name: "Check Plex sign-in" }));
  const signal = check.mock.calls[0]![2];
  verified.mockClear();
  view.rerender(<p>Shared playback device</p>);
  expect(signal.aborted).toBe(true);
  await act(async () => resolve({ status: "verified", profileName: "Stale fixture profile" }));
  expect(verified).not.toHaveBeenCalled();
  expect(screen.queryByText(/Stale fixture profile/)).toBeNull();
});
