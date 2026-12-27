import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { EndingRuleSettingsState } from "@hearalong/shared";
import { afterEach, expect, it, vi } from "vitest";
import { setupApi } from "../api/setupApi.js";
import { EndingRuleSettings } from "./EndingRuleSettings.js";

const data = (title: string): EndingRuleSettingsState => ({
  defaultPercentage: null,
  titles: [{ id: title, title, rule: null }],
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("ignores late search responses and keeps the title editor locked until the correct result arrives", async () => {
  let finish!: (value: EndingRuleSettingsState) => void;
  const stale = new Promise<EndingRuleSettingsState>(resolve => {
    finish = resolve;
  });
  const search = vi
    .spyOn(setupApi, "endingRules")
    .mockResolvedValueOnce(data("Initial"))
    .mockReturnValueOnce(stale)
    .mockResolvedValueOnce(data("Newer"));
  render(<EndingRuleSettings />);
  const input = await screen.findByLabelText("Search prepared titles");
  const edit = screen.getByRole("button", { name: "Edit title ending rule" });
  fireEvent.change(input, { target: { value: "Earlier" } });
  expect(edit).toBeDisabled();
  await waitFor(() => expect(search).toHaveBeenCalledTimes(2));
  fireEvent.change(input, { target: { value: "Newer" } });
  await screen.findByRole("option", { name: "Newer" });
  expect(search.mock.calls[1]?.[2]?.aborted).toBe(true);
  await act(async () => {
    finish(data("Earlier"));
  });
  expect(screen.queryByRole("option", { name: "Earlier" })).toBeNull();
  expect(edit).toBeEnabled();
});

it("keeps previous results and retries the failed page without repeating a save", async () => {
  const search = vi
    .spyOn(setupApi, "endingRules")
    .mockResolvedValueOnce({ ...data("First"), more: true })
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...data("Second"), indexUnavailable: true });
  render(<EndingRuleSettings />);
  fireEvent.click(await screen.findByRole("button", { name: "Next titles" }));
  const retry = await screen.findByRole("button", { name: "Retry ending rules" });
  expect(screen.getByRole("option", { name: "First" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Edit title ending rule" })).toBeDisabled();
  fireEvent.click(retry);
  await screen.findByRole("option", { name: "Second" });
  expect(search.mock.calls.map(call => call[1])).toEqual([0, 25, 25]);
  expect(screen.getByText(/prepared title list is incomplete/)).toBeVisible();
});
