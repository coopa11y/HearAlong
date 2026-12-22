import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AudioPreparationStatus } from "@hearalong/shared";
import { afterEach, expect, it, vi } from "vitest";
import { PreparationIssuesNotice } from "./PreparationIssuesNotice.js";

const healthy: AudioPreparationStatus = {
  available: true,
  configuredPairs: 1,
  ready: 2,
  reviewRequired: 0,
  errors: 0,
  lastCycle: null,
  message: "Preparation is healthy.",
  issues: [],
};
const attention: AudioPreparationStatus = {
  ...healthy,
  reviewRequired: 1,
  message: "One preparation issue.",
  issues: [
    { id: "fixture", title: "Example movie", reason: "Needs review.", error: false, attempts: 1, actionPending: false },
  ],
};

afterEach(cleanup);

it("reports the full review count even if only the first page is loaded", () => {
  render(<PreparationIssuesNotice status={{ ...attention, reviewRequired: 127 }} onRetry={vi.fn()} />);
  expect(screen.getByText("127 preparation issues")).toBeVisible();
});

it("only puts the preparation action up front when there are issues, and returns focus on close", () => {
  const onRetry = vi.fn(async () => undefined);
  const view = render(<PreparationIssuesNotice status={healthy} onRetry={onRetry} />);
  expect(screen.queryByRole("region", { name: "Needs attention" })).not.toBeInTheDocument();
  view.rerender(<PreparationIssuesNotice status={attention} onRetry={onRetry} />);
  const notice = screen.getByRole("region", { name: "Needs attention" });
  expect(within(notice).getByText("1 preparation issue")).toBeVisible();
  const opener = within(notice).getByRole("button", { name: "View preparation issues" });
  opener.focus();
  fireEvent.click(opener);
  const dialog = screen.getByRole("dialog", { name: "Companion preparation" });
  expect(within(dialog).getByRole("button", { name: "Retry preparation: Example movie" })).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(opener).toHaveFocus();
  expect(onRetry).not.toHaveBeenCalled();
});

it("keeps the dialog open after the last issue clears and returns focus to the page title", async () => {
  const onRetry = vi.fn(async () => undefined);
  const view = (status: AudioPreparationStatus) => (
    <>
      <h2 tabIndex={-1} data-product-view-title>
        Server activity
      </h2>
      <PreparationIssuesNotice status={status} onRetry={onRetry} />
    </>
  );
  const { rerender } = render(view(attention));
  fireEvent.click(screen.getByRole("button", { name: "View preparation issues" }));
  rerender(view(healthy));
  expect(screen.getByText("No issues are currently reported.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.getByRole("heading", { name: "Server activity" })).toHaveFocus());
  expect(screen.queryByRole("region", { name: "Needs attention" })).not.toBeInTheDocument();
});
