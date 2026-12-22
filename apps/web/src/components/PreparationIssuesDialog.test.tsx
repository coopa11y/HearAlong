import { createRef } from "react";
import type { AudioPreparationIssue, AudioPreparationStatus } from "@hearalong/shared";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { PreparationIssuesDialog } from "./PreparationIssuesDialog.js";

it("does not infer success from outages or an issue falling off the list", async () => {
  const id = "a".repeat(64);
  const item = { id, title: "Fixture Movie", reason: "Review needed", attempts: 1, error: false, actionPending: false };
  const healthy: AudioPreparationStatus = {
    available: true,
    configuredPairs: 1,
    ready: 0,
    reviewRequired: 1,
    errors: 0,
    lastCycle: "2026-12-01T12:00:00.000Z",
    message: "One fixture title needs review.",
    issues: [item],
  };
  const onRetry = vi.fn(async () => undefined);
  const returnFocusRef = createRef<HTMLElement>();
  const view = (status: AudioPreparationStatus) => (
    <PreparationIssuesDialog
      status={status}
      onRetry={onRetry}
      onClose={() => undefined}
      returnFocusRef={returnFocusRef}
    />
  );
  const { rerender } = render(view(healthy));
  fireEvent.click(screen.getByRole("button", { name: "Retry preparation: Fixture Movie" }));
  await screen.findByText(/Retry queued for Fixture Movie/);
  rerender(view({ ...healthy, reviewRequired: 251, issues: [] }));
  expect(screen.getByRole("status")).toHaveTextContent("Retry queued");
  rerender(view({ ...healthy, available: false, message: "Worker status unreadable.", issues: [] }));
  expect(screen.getByRole("status")).toHaveTextContent("Waiting for worker status for Fixture Movie");
  expect(screen.queryByText("Worker status unreadable.")).not.toBeInTheDocument();
  rerender(view({ ...healthy, retryOutcomes: { [id]: "needs-review" } }));
  expect(screen.getByRole("status")).toHaveTextContent("still needs preparation review");
  rerender(view({ ...healthy, issues: [], retryOutcomes: { [id]: "verified" } }));
  expect(screen.getByRole("status")).toHaveTextContent("Verified companion audio for Fixture Movie");
});

it("shows a new retry failure without losing another title's verification outcome", async () => {
  const issue = (title: string, id: string): AudioPreparationIssue => ({
    id: id.repeat(64),
    title,
    reason: "Review needed",
    attempts: 1,
    error: false,
    actionPending: false,
  });
  const first = issue("First", "a"),
    second = issue("Second", "b");
  const status: AudioPreparationStatus = {
    available: true,
    configuredPairs: 1,
    ready: 0,
    reviewRequired: 2,
    errors: 0,
    lastCycle: null,
    message: "Two fixture titles need review.",
    issues: [first, second],
  };
  const retry = vi.fn(async (id: string) => {
    if (id === second.id) throw Error("Worker rejected the request.");
  });
  const opener = createRef<HTMLElement>();
  const view = (snapshot: AudioPreparationStatus) => (
    <PreparationIssuesDialog status={snapshot} onRetry={retry} onClose={() => undefined} returnFocusRef={opener} />
  );
  const { rerender } = render(view(status));
  fireEvent.click(screen.getByRole("button", { name: "Retry preparation: First" }));
  await screen.findByText(/Retry queued for First/);
  rerender(view({ ...status, retryOutcomes: { [first.id]: "needs-review" } }));
  fireEvent.click(screen.getByRole("button", { name: "Retry preparation: Second" }));
  expect(await screen.findByText("Could not queue retry for Second: Worker rejected the request.")).toHaveAttribute(
    "role",
    "status",
  );
  expect(screen.getByText("The retry for First still needs preparation review.")).toBeVisible();
});
