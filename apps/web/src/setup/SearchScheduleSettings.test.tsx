import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { defaultSearchSchedule, searchScheduleReasons, type SearchSchedulePage } from "@hearalong/shared";
import { SearchScheduleActivity } from "../activity/SearchScheduleActivity.js";
import { searchApi } from "../api/searchApi.js";
import { SetupRequestError } from "../api/settingsRequest.js";
import { SearchScheduleSettings } from "./SearchScheduleSettings.js";
import { json, renderSettings } from "./settingsTestSupport.js";

const disabled: SearchSchedulePage = {
  options: defaultSearchSchedule,
  pairs: { radarr: true, sonarr: true },
  requiresApproval: false,
  available: true,
  revision: "",
  approval: "pair-one",
  paused: false,
  requested: false,
  report: null,
};
const enabled: SearchSchedulePage = {
  ...disabled,
  revision: "v1",
  options: { ...defaultSearchSchedule, enabled: true, radarr: true },
  report: {
    checkedAt: 1_800_000_000,
    nextRun: 1_800_000_800,
    cooldown: 2,
    eligible: 12,
    used: 7,
    downloads: 0,
    pendingImports: 1,
    lastRun: null,
    submitted: 0,
    skipped: 0,
    running: false,
    reason: searchScheduleReasons.waiting,
    preview: [{ identity: "tmdb:42", label: "Prairie Signal" }],
  },
};
const button = (name: string) => screen.getByRole("button", { name });
const toggle = () => screen.findByRole("checkbox", { name: "Enable scheduled searches" });
const save = () => button("Save scheduled searches");
const refresh = () => fireEvent.click(button("Refresh search schedule"));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("loads only on demand, requires a connected pair and keeps the scope independent of inventory and sync", async () => {
  const fetcher = vi.fn(async (url, init) => {
    if (url === "/api/setup/arr-connections") return json({ editable: true, connections: [], lastResult: null });
    if (url !== "/api/setup/search-schedule") throw new Error("Unexpected request");
    return init?.method === "PUT"
      ? json({ ...enabled, options: JSON.parse(init.body).options })
      : json({ ...disabled, pairs: { radarr: true, sonarr: false } });
  });
  vi.stubGlobal("fetch", fetcher);
  renderSettings("plugins");
  fireEvent.click(await screen.findByRole("button", { name: "Manage Arr Automation" }));
  const section = button("Scheduled searches");
  expect(section).toHaveAttribute("aria-expanded", "false");
  expect(fetcher.mock.calls.some(([url]) => url === "/api/setup/search-schedule")).toBe(false);
  fireEvent.click(section);
  expect(await toggle()).not.toBeChecked();
  fireEvent.click(await toggle());
  expect(save()).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("checkbox", { name: /Companion Sonarr episodes/ })).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: "Companion Radarr movies" }));
  expect(screen.getByLabelText("Include existing library titles")).not.toBeChecked();
  expect(screen.getByLabelText("Prioritize new titles")).toBeChecked();
  const windowButton = button("Run window");
  expect(windowButton).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("Any time")).toBeVisible();
  fireEvent.click(windowButton);
  fireEvent.change(screen.getByLabelText("Start hour (UTC)"), { target: { value: "22" } });
  fireEvent.change(screen.getByLabelText("End hour (UTC)"), { target: { value: "5" } });
  fireEvent.click(windowButton);
  expect(screen.getByText("22:00 to 05:00 UTC (overnight)")).toBeVisible();
  fireEvent.click(section);
  fireEvent.click(button("Done"));
  fireEvent.click(button("Keep editing"));
  fireEvent.click(section);
  fireEvent.click(save());
  const confirm = screen.getByRole("dialog", { name: "Apply scheduled searches?" });
  expect(confirm).toHaveTextContent(/Radarr: up to 5/);
  expect(confirm).not.toHaveTextContent("Sonarr");
  expect(button("Cancel")).toHaveFocus();
  fireEvent.click(button("Cancel"));
  expect(save()).toHaveFocus();
  expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(0);
  fireEvent.click(save());
  fireEvent.click(button("Confirm scheduled searches"));
  await screen.findByText(/^Scheduled searches saved/);
  const writes = fetcher.mock.calls.filter(([, init]) => init?.method === "PUT");
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0]?.[1]?.body)).toEqual({
    revision: "",
    approval: disabled.approval,
    options: { ...enabled.options, startHour: 22, endHour: 5 },
  });
});

it("keeps limit edits and summaries scoped to the selected apps while sections are closed", async () => {
  vi.spyOn(searchApi, "searchSchedule").mockResolvedValue(enabled);
  const write = vi.spyOn(searchApi, "saveSearchSchedule");
  render(<SearchScheduleSettings connected />);
  await toggle();
  const limits = button("Search limits");
  const downloads = button("Download safeguards");
  expect(limits).toHaveAttribute("aria-expanded", "false");
  expect(downloads).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("5 movies per run. 50 searches per day")).toBeVisible();
  fireEvent.click(screen.getByLabelText("Companion Sonarr episodes"));
  fireEvent.click(limits);
  fireEvent.change(screen.getByLabelText("Episodes per run"), { target: { value: "1" } });
  fireEvent.click(limits);
  expect(screen.getByText("5 movies and 1 episode per run. 50 searches per day")).toBeVisible();
  fireEvent.click(downloads);
  fireEvent.change(screen.getByLabelText("Minimum free space (GB)"), { target: { value: "70" } });
  fireEvent.click(downloads);
  expect(screen.getByText("3 concurrent downloads. At least 70 GB free")).toBeVisible();
  fireEvent.click(limits);
  expect(screen.getByRole("spinbutton", { name: "Episodes per run" })).toHaveValue(1);
  fireEvent.click(button("Reset changes to scheduled searches"));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reset changes" }));
  expect(screen.queryByLabelText("Episodes per run")).toBeNull();
  expect(screen.getByText("3 concurrent downloads. At least 50 GB free")).toBeVisible();
  expect(write).not.toHaveBeenCalled();
});

it("preserves a stale draft and requires reset after another admin saves a new revision", async () => {
  vi.spyOn(searchApi, "searchSchedule")
    .mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce({
      ...enabled,
      revision: "v2",
      options: { ...enabled.options, retryDays: 12 },
    });
  const write = vi
    .spyOn(searchApi, "saveSearchSchedule")
    .mockRejectedValue(new SetupRequestError("Schedule changed.", 409));
  render(<SearchScheduleSettings connected />);
  const retries = await screen.findByRole("button", { name: "Retries" });
  fireEvent.click(retries);
  const days = screen.getByLabelText("Days before retrying");
  fireEvent.change(days, { target: { value: "0" } });
  fireEvent.click(retries);
  expect(screen.getByText("Days before retrying: enter a whole number from 1 to 90.")).toBeVisible();
  fireEvent.click(save());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(days).toBeVisible();
  fireEvent.change(days, { target: { value: "9" } });
  fireEvent.click(save());
  fireEvent.click(button("Confirm scheduled searches"));
  await screen.findByRole("alert");
  expect(save()).toHaveAttribute("aria-disabled", "true");
  refresh();
  await screen.findByText(/schedule or Arr connections changed/);
  expect(days).toHaveValue(9);
  expect(save()).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(button("Reset changes to scheduled searches"));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reset changes" }));
  expect(days).toHaveValue(12);
  expect(write).toHaveBeenCalledOnce();
});

it("does not adopt a changed pair approval on refresh, even when the schedule revision is unchanged", async () => {
  vi.spyOn(searchApi, "searchSchedule")
    .mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce({ ...enabled, approval: "pair-two", requiresApproval: true });
  const write = vi.spyOn(searchApi, "saveSearchSchedule");
  render(<SearchScheduleSettings connected />);
  const interval = await screen.findByLabelText("Hours between runs");
  fireEvent.change(interval, { target: { value: "12" } });
  refresh();
  await screen.findByText(/schedule or Arr connections changed/);
  expect(interval).toHaveValue(12);
  fireEvent.click(save());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(write).not.toHaveBeenCalled();
});

it("lets admins inspect each section while refreshing but locks all edits until the response arrives", async () => {
  vi.spyOn(searchApi, "searchSchedule").mockResolvedValue(enabled);
  render(<SearchScheduleSettings connected />);
  const checkbox = await toggle();
  refresh();
  expect(checkbox).toBeDisabled();
  for (const name of ["Run window", "Search limits", "Download safeguards", "Retries"]) {
    const trigger = button(name);
    expect(trigger).toBeEnabled();
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  }
  const controls = [
    "Companion Radarr movies",
    "Hours between runs",
    "Start hour (UTC)",
    "Movies per run",
    "Minimum free space (GB)",
    "Days before retrying",
  ].map(label => screen.getByLabelText(label));
  for (const control of controls) {
    expect(control).toBeVisible();
    expect(control).toBeDisabled();
  }
  await screen.findByText("Search schedule refreshed.");
  for (const control of controls) expect(control).toBeEnabled();
});

it("can review and turn off an existing schedule without granting new access when the plugin is offline", async () => {
  vi.spyOn(searchApi, "searchSchedule").mockResolvedValue({ ...enabled, available: false });
  const write = vi.fn(async (_url: string, _init: RequestInit) => json({ ...disabled, available: false }));
  vi.stubGlobal("fetch", write);
  render(<SearchScheduleSettings connected={false} />);
  const checkbox = await toggle();
  expect(screen.getByLabelText("Hours between runs")).toBeDisabled();
  const limits = button("Search limits");
  expect(limits).toBeEnabled();
  fireEvent.click(limits);
  expect(screen.getByLabelText("Movies per run")).toHaveValue(5);
  expect(screen.getByLabelText("Movies per run")).toBeDisabled();
  fireEvent.click(checkbox);
  fireEvent.click(save());
  fireEvent.click(button("Confirm scheduled searches"));
  await screen.findByText("Scheduled searches disabled.");
  expect(checkbox).toBeDisabled();
  expect(write).toHaveBeenCalledOnce();
  expect(JSON.parse(String(write.mock.calls[0]?.[1].body))).toEqual({
    revision: "v1",
    options: { ...enabled.options, enabled: false },
  });
});

it("requires explicit confirmation to authorize changed bindings, even with no other edits", async () => {
  vi.spyOn(searchApi, "searchSchedule").mockResolvedValue({ ...enabled, requiresApproval: true });
  const write = vi.spyOn(searchApi, "saveSearchSchedule").mockResolvedValue(enabled);
  render(<SearchScheduleSettings connected />);
  await screen.findByText(/^Connections changed/);
  fireEvent.click(save());
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(button("Confirm scheduled searches"));
  await screen.findByText(/^Scheduled searches saved/);
  expect(write).toHaveBeenCalledExactlyOnceWith(enabled.revision, enabled.options, enabled.approval);
  expect(save()).toHaveAttribute("aria-disabled", "true");
});

it("previews without sending and blocks duplicates while a run is unconfirmed or pending", async () => {
  vi.spyOn(searchApi, "searchSchedule")
    .mockResolvedValueOnce(enabled)
    .mockResolvedValueOnce({ ...enabled, revision: "v2", requested: true });
  let fail!: (reason: Error) => void;
  const control = vi.spyOn(searchApi, "controlSearchSchedule").mockReturnValue(
    new Promise((_, reject) => {
      fail = reject;
    }),
  );
  render(<SearchScheduleActivity />);
  const preview = await screen.findByRole("button", { name: "Preview next run" });
  expect(screen.getByText("7 of 50")).toBeVisible();
  fireEvent.click(preview);
  expect(screen.getByRole("dialog")).toHaveTextContent("Prairie Signal (tmdb:42)");
  fireEvent.click(button("Close"));
  expect(preview).toHaveFocus();
  const run = button("Run now");
  fireEvent.click(run);
  fireEvent.click(button("Cancel"));
  expect(control).not.toHaveBeenCalled();
  fireEvent.click(run);
  fireEvent.click(button("Confirm run"));
  expect(run).toHaveFocus();
  expect(run).toHaveAttribute("aria-busy", "true");
  fireEvent.click(run);
  await act(async () => fail(new Error("Request interrupted")));
  expect(await screen.findByRole("alert")).toHaveTextContent(/Refresh the schedule/);
  fireEvent.click(run);
  expect(screen.queryByRole("dialog")).toBeNull();
  refresh();
  await screen.findByText("A run is pending.");
  expect(run).toHaveAttribute("aria-disabled", "true");
  expect(control).toHaveBeenCalledExactlyOnceWith("v1", "run");
});

it("allows pause while disconnected but does not allow resume or run until the approval is current", async () => {
  const offline = { ...enabled, available: false, report: null };
  const paused = { ...offline, paused: true, revision: "v2" };
  vi.spyOn(searchApi, "searchSchedule")
    .mockResolvedValueOnce(offline)
    .mockResolvedValueOnce({ ...paused, available: true, requiresApproval: true });
  const control = vi.spyOn(searchApi, "controlSearchSchedule").mockResolvedValue(paused);
  render(<SearchScheduleActivity />);
  fireEvent.click(await screen.findByRole("button", { name: "Pause searches" }));
  const resume = await screen.findByRole("button", { name: "Resume searches" });
  expect(resume).toHaveAttribute("aria-disabled", "true");
  refresh();
  await screen.findByText(/^Connections changed/);
  fireEvent.click(resume);
  fireEvent.click(button("Run now"));
  expect(control).toHaveBeenCalledExactlyOnceWith("v1", "pause");
  expect(screen.queryByRole("dialog")).toBeNull();
});
