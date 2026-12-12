import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CompanionSearchPanel } from "./CompanionSearchPanel.js";

const findings = [{ identity: "tmdb:42", state: "missing" }, { identity: "tmdb:43", state: "not-monitored" }];
const json = (value: unknown) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("does not offer search until the controller accepts requests", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({ enabled: false, accepting: false, requests: [] })));
  render(<CompanionSearchPanel findings={findings} available />);
  expect(await screen.findByText(/Inventory remains read-only/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /Search for companion audio/ })).not.toBeInTheDocument();
});

it("requires confirmation, returns focus and keeps a request visible after the finding disappears", async () => {
  const fetcher = vi.fn(async (_url: string, init?: RequestInit) => init?.method === "POST" ? json({ queued: true })
    : json({ enabled: true, accepting: true, requests: [] }));
  vi.stubGlobal("fetch", fetcher);
  const page = render(<CompanionSearchPanel findings={findings} available />);
  const search = await screen.findByRole("button", { name: "Search for companion audio for tmdb:42" });
  expect(screen.queryByRole("button", { name: /tmdb:43/ })).not.toBeInTheDocument();
  fireEvent.click(search);
  const dialog = screen.getByRole("dialog", { name: "Search for companion audio" });
  expect(fetcher.mock.calls.some(([, request]) => request?.method === "POST")).toBe(false);
  fireEvent.click(within(dialog).getByRole("button", { name: "Confirm one search" }));
  expect(await screen.findByText(/Search requested for tmdb:42/)).toBeVisible();
  expect(search).toHaveFocus();
  expect(search).toHaveAttribute("aria-disabled", "true");
  expect(fetcher.mock.calls.find(([, request]) => request?.method === "POST")?.[1]?.body)
    .toBe(JSON.stringify({ identity: "tmdb:42", confirmed: true }));
  page.rerender(<CompanionSearchPanel findings={[]} available />);
  expect(within(screen.getByRole("region", { name: "Search requests" })).getByText(/Queued for the controller/)).toBeVisible();
});
