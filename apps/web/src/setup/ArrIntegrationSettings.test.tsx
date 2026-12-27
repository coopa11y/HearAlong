import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InventoryPage } from "@hearalong/shared";
import { searchApi } from "../api/searchApi.js";
import { setupApi } from "../api/setupApi.js";
import { ArrIntegrationSettings } from "./ArrIntegrationSettings.js";

const first: InventoryPage = {
  scans: [
    { kind: "movie", state: "invalid-path", checked: 10, total: 10, held: 1, example: "tmdb:42", lastGood: 12345 },
    { kind: "series", state: "rate-limited", checked: 8, total: 1000, held: 0, example: "", lastGood: null },
  ],
  mode: "ongoing",
  configured: true,
  available: true,
  options: { ongoing: true, backfill: false },
  findings: [{ identity: "tmdb:1", label: "One", state: "missing" }],
  next: "tmdb:1",
};
const second = { ...first, next: null, findings: [{ identity: "tmdb:2", label: "Two", state: "missing" }] };
const button = (name: string) => screen.getByRole("button", { name });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function open() {
  vi.spyOn(searchApi, "companionSearchStatus").mockResolvedValue({ enabled: true, accepting: true, requests: [] });
  const read = vi.spyOn(setupApi, "companionInventory").mockResolvedValue(first);
  render(<ArrIntegrationSettings view="activity" />);
  fireEvent.click(await screen.findByRole("button", { name: "View inventory findings" }));
  await screen.findByText("One");
  return read;
}

it("uses the enabled inventory and preserves the page on refresh, failure and recovery", async () => {
  const read = await open();
  const scans = screen.getByRole("list", { name: "Inventory scans" });
  expect(scans).toHaveTextContent(/Radarr: 10 of 10.*Correct the affected title folders.*tmdb:42/);
  expect(scans).toHaveTextContent(/Sonarr: 8 of 1000.*at least a minute.*none yet/);
  expect(screen.getByRole("combobox", { name: "Show findings" })).toHaveValue("ongoing");
  read.mockResolvedValueOnce(second);
  fireEvent.click(button("Next findings page"));
  await screen.findByText("Two");
  read.mockRejectedValueOnce(new Error("unreadable"));
  fireEvent.click(button("Refresh findings"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Monitor ongoing page 2");
  expect(button("Search for companion audio for Two")).toHaveAttribute("aria-disabled", "true");
  read.mockResolvedValueOnce(second);
  fireEvent.click(button("Refresh findings"));
  await screen.findByText(/Inventory findings refreshed. Page 2/);
  expect(read).toHaveBeenLastCalledWith("ongoing", first.next);
  fireEvent.click(button("Previous findings page"));
  await screen.findByText("One");
  expect(read).toHaveBeenLastCalledWith("ongoing", "");
  expect(button("Previous findings page")).toHaveAttribute("aria-disabled", "true");
});

it("explains uncertain files without offering a search while other titles stay available", async () => {
  const read = await open();
  read.mockResolvedValueOnce({
    ...first,
    scans: [{ kind: "movie", state: "unknown", checked: 2, total: 2, held: 0, example: "", lastGood: null }],
    findings: [...first.findings, { identity: "tmdb:2", label: "Two", state: "unknown" }],
  });
  fireEvent.click(button("Refresh findings"));
  expect(await screen.findByText(/Arr did not confirm every file status/)).toBeVisible();
  expect(screen.getByText(/Check this title’s file status/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Search for companion audio for Two" })).toBeNull();
  expect(button("Search for companion audio for One")).not.toHaveAttribute("aria-disabled", "true");
});

it("ignores a late response after Close and resets the cursor when changing views", async () => {
  const read = await open();
  let respond!: (page: InventoryPage) => void;
  const pending = new Promise<InventoryPage>(resolve => {
    respond = resolve;
  });
  read.mockReturnValueOnce(pending);
  fireEvent.click(button("Next findings page"));
  fireEvent.click(button("Close"));
  await act(async () => {
    respond(second);
    await pending;
  });
  fireEvent.click(button("View inventory findings"));
  expect(screen.getByText("One")).toBeVisible();
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "backfill" } });
  await screen.findByText(/This view is off/);
  expect(read).toHaveBeenLastCalledWith("backfill", "");
});
