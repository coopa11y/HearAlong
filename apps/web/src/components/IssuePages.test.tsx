import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { IssuePages } from "./IssuePages.js";

afterEach(cleanup);

function pages(revision: string, load: (offset: number) => Promise<number[]>, refreshKey?: string) {
  return (
    <IssuePages
      name="preparation issues"
      revision={revision}
      refreshKey={refreshKey}
      total={2001}
      initial={[1, 2]}
      load={load}
    >
      {rows => <p>Issues: {rows.join(", ")}</p>}
    </IssuePages>
  );
}

it("keeps the current list during failure, supports a direct jump, and preserves button focus", async () => {
  const load = vi
    .fn(async (start: number) => [start + 1, start + 2])
    .mockRejectedValueOnce(Error("Report unavailable"))
    .mockResolvedValueOnce([2001]);
  render(pages("one", load));
  const next = screen.getByRole("button", { name: "Next page of preparation issues" });
  next.focus();
  fireEvent.click(next);
  expect(await screen.findByRole("alert")).toHaveTextContent("Report unavailable");
  expect(next).toHaveFocus();
  expect(screen.getByText("Issues: 1, 2")).toBeVisible();
  const field = screen.getByRole("textbox", { name: "Page" });
  fireEvent.change(field, { target: { value: "1001" } });
  fireEvent.keyDown(field, { key: "Enter" });
  await screen.findByText("Issues: 2001");
  expect(load).toHaveBeenLastCalledWith(2000);
  expect(next).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(screen.getByRole("button", { name: "Previous page of preparation issues" }));
  expect(await screen.findByText("Issues: 1999, 2000")).toBeVisible();
});

it("updates controls on a later page without temporarily jumping back to page one", async () => {
  const load = vi.fn(async () => [3, 4]);
  const { rerender } = render(pages("one", load));
  fireEvent.click(screen.getByRole("button", { name: "Next page of preparation issues" }));
  await screen.findByText("Issues: 3, 4");
  load.mockResolvedValue([3, 5]);
  rerender(pages("one", load, "pending"));
  expect(screen.getByText("Issues: 3, 4")).toBeVisible();
  await screen.findByText("Issues: 3, 5");
  expect(load).toHaveBeenLastCalledWith(2);
});

it("refreshes the same page when the queue changes", async () => {
  const load = vi.fn(async () => [3, 4]);
  const { rerender } = render(pages("one", load));
  fireEvent.click(screen.getByRole("button", { name: "Next page of preparation issues" }));
  await screen.findByText("Issues: 3, 4");
  load.mockResolvedValue([4, 5]);
  rerender(pages("two", load));
  await screen.findByText("Issues: 4, 5");
  expect(load).toHaveBeenLastCalledWith(2);
});

it("does not mix a delayed page with a refreshed report", async () => {
  let complete!: (rows: number[]) => void;
  const load = vi.fn(
    () =>
      new Promise<number[]>(resolve => {
        complete = resolve;
      }),
  );
  const { rerender } = render(pages("one", load));
  const next = screen.getByRole("button", { name: "Next page of preparation issues" });
  fireEvent.click(next);
  fireEvent.click(next);
  expect(load).toHaveBeenCalledTimes(1);
  rerender(pages("two", load));
  await act(async () => complete([3, 4]));
  expect(screen.getByText("Issues: 1, 2")).toBeVisible();
  expect(next).not.toHaveAttribute("aria-disabled");
});
