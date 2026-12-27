import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { searchApi } from "../api/searchApi.js";
import { CompanionSearchPanel } from "./CompanionSearchPanel.js";

const findings = [
  { identity: "tmdb:42", state: "missing" },
  { identity: "tmdb:43", state: "not-monitored" },
];
const json = (value: unknown) =>
  new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("allows a fresh confirmation only for a request known not to have been sent", async () => {
  vi.spyOn(searchApi, "companionSearchStatus").mockResolvedValue({
    enabled: true,
    accepting: true,
    requests: [
      { identity: "tmdb:42", phase: "unsent" },
      { identity: "tmdb:43", phase: "review" },
    ],
  });
  const send = vi.spyOn(searchApi, "requestCompanionSearch").mockResolvedValue({ queued: true });
  render(<CompanionSearchPanel findings={findings.map(row => ({ ...row, state: "missing" }))} available />);
  await screen.findByText(/Not sent/);
  const blocked = screen.getByRole("button", { name: /for tmdb:43/ });
  expect(blocked).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(blocked);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /for tmdb:42/ }));
  expect(send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm one search" }));
  await screen.findByText(/Search requested for tmdb:42/);
  expect(send).toHaveBeenCalledExactlyOnceWith("tmdb:42");
});

it("explains a previous preparation next to the missing title without offering a duplicate", async () => {
  vi.spyOn(searchApi, "companionSearchStatus").mockResolvedValue({
    enabled: true,
    accepting: true,
    requests: [{ identity: "tmdb:42", phase: "previously-ready" }],
  });
  render(<CompanionSearchPanel findings={findings} available />);
  const search = await screen.findByRole("button", { name: /for tmdb:42/ });
  expect(search).toHaveAccessibleDescription(/Prepared previously.*Check the file.*duplicate search/);
  fireEvent.click(search);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("does not offer search until the controller accepts requests", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => json({ enabled: false, accepting: false, requests: [] })),
  );
  render(<CompanionSearchPanel findings={findings} available />);
  expect(await screen.findByText(/Inventory remains read-only/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /Search for companion audio/ })).not.toBeInTheDocument();
});

it("requires confirmation, returns focus and keeps a request visible after the finding disappears", async () => {
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST" ? json({ queued: true }) : json({ enabled: true, accepting: true, requests: [] }),
  );
  vi.stubGlobal("fetch", fetcher);
  const page = render(<CompanionSearchPanel findings={findings} available />);
  const search = await screen.findByRole("button", { name: "Search for companion audio for tmdb:42" });
  expect(fetcher.mock.calls[0]?.[0]).toContain("visible=tmdb%3A42");
  expect(screen.queryByRole("button", { name: /tmdb:43/ })).not.toBeInTheDocument();
  fireEvent.click(search);
  const dialog = screen.getByRole("dialog", { name: "Search for companion audio" });
  expect(fetcher.mock.calls.some(([, request]) => request?.method === "POST")).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm one search" }));
  expect(await screen.findByText(/Search requested for tmdb:42/)).toBeVisible();
  expect(search).toHaveFocus();
  expect(search).toHaveAttribute("aria-disabled", "true");
  expect(fetcher.mock.calls.find(([, request]) => request?.method === "POST")?.[1]?.body).toBe(
    JSON.stringify({ identity: "tmdb:42", confirmed: true }),
  );
  page.rerender(<CompanionSearchPanel findings={[]} available />);
  expect(
    within(screen.getByRole("region", { name: "Search requests" })).getByText(/Queued for the controller/),
  ).toBeVisible();
});

it("will not submit if the title or inventory becomes unavailable before confirmation", async () => {
  vi.spyOn(searchApi, "companionSearchStatus").mockResolvedValue({ enabled: true, accepting: true, requests: [] });
  const send = vi.spyOn(searchApi, "requestCompanionSearch").mockResolvedValue({ queued: true });
  const view = render(<CompanionSearchPanel findings={findings} available />);
  fireEvent.click(await screen.findByRole("button", { name: "Search for companion audio for tmdb:42" }));
  view.rerender(<CompanionSearchPanel findings={findings} available={false} />);
  const confirm = screen.getByRole("button", { name: "Confirm one search" });
  expect(confirm).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(confirm);
  view.rerender(<CompanionSearchPanel findings={[]} available />);
  expect(screen.getByText(/This search is no longer available/)).toBeVisible();
  fireEvent.click(confirm);
  expect(send).not.toHaveBeenCalled();
});

it("ignores a stale poll that would erase a queued request and re-enable its button", async () => {
  vi.useFakeTimers();
  const ready = { enabled: true, accepting: true, requests: [] };
  let finish!: (status: typeof ready) => void;
  const delayed = new Promise<typeof ready>(resolve => {
    finish = resolve;
  });
  const read = vi.spyOn(searchApi, "companionSearchStatus").mockResolvedValueOnce(ready).mockReturnValueOnce(delayed);
  const send = vi.spyOn(searchApi, "requestCompanionSearch").mockResolvedValue({ queued: true });
  render(<CompanionSearchPanel findings={findings} available />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(read).toHaveBeenCalledTimes(2);
  const search = screen.getByRole("button", { name: "Search for companion audio for tmdb:42" });
  fireEvent.click(search);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Confirm one search" }));
  });
  await act(async () => finish(ready));
  expect(screen.getByText(/Queued for the controller/)).toBeVisible();
  expect(search).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(search);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(send).toHaveBeenCalledOnce();
});

it("does not report a rejected request as queued", async () => {
  vi.spyOn(searchApi, "companionSearchStatus").mockResolvedValue({ enabled: true, accepting: true, requests: [] });
  vi.spyOn(searchApi, "requestCompanionSearch").mockResolvedValue({ queued: false });
  render(<CompanionSearchPanel findings={findings} available />);
  fireEvent.click(await screen.findByRole("button", { name: "Search for companion audio for tmdb:42" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm one search" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("did not queue");
  expect(screen.queryByRole("region", { name: "Search requests" })).toBeNull();
});
