import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LibraryScanStatus } from "@hearalong/shared";
import { afterEach, expect, it, vi } from "vitest";
import { libraryApi } from "../api/libraryApi.js";
import { ServerLibraryActivity } from "./ServerLibraryActivity.js";

const verified: LibraryScanStatus = {
  scanning: false,
  lastFailureAt: null,
  lastScanAt: "2026-01-01T12:00:00Z",
  lastVerifiedAt: "2026-01-01T12:00:00Z",
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows scan state without waiting on the media server connection check", async () => {
  let finish!: (response: Response) => void;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      () =>
        new Promise<Response>(resolve => {
          finish = resolve;
        }),
    ),
  );
  vi.spyOn(libraryApi, "scanStatus").mockResolvedValue(verified);
  render(<ServerLibraryActivity server="den" name="Den" />);
  expect(await screen.findByText("Idle")).toBeVisible();
  expect(screen.getByText("Checking the connection…")).toBeVisible();
  await act(async () => finish(new Response(null, { status: 503 })));
  expect(screen.getByText("Unavailable")).toBeVisible();
  expect(screen.getByText("Idle")).toBeVisible();
});

it("does not let a delayed background read undo a completed manual refresh", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
  let finish!: (status: LibraryScanStatus) => void;
  const slow = new Promise<LibraryScanStatus>(resolve => {
    finish = resolve;
  });
  const scan = vi.spyOn(libraryApi, "scanStatus").mockReturnValueOnce(slow).mockResolvedValue(verified);
  const start = vi.spyOn(libraryApi, "refresh").mockResolvedValue({ status: "started" });
  render(<ServerLibraryActivity server="den" name="Den" />);
  const refresh = screen.getByRole("button", { name: "Refresh now for Den" });
  await act(async () => {
    fireEvent.click(refresh);
  });
  expect(scan.mock.calls[0]?.[0].aborted).toBe(true);
  expect(refresh).toHaveAttribute("aria-busy", "true");
  fireEvent.click(refresh);
  expect(start).toHaveBeenCalledOnce();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  await act(async () => finish({ ...verified, availabilityStale: true, lastFailureAt: "2026-01-01T11:00:00Z" }));
  expect(screen.getByRole("status")).toHaveTextContent("Library refresh completed for Den.");
  expect(screen.getByText("Idle")).toBeVisible();
  expect(screen.queryByText(/Audio sources changed/)).toBeNull();
});
