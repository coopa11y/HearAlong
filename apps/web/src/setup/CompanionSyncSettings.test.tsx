import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CompanionSyncPage, CompanionSyncPair, CompanionSyncSaved } from "@hearalong/shared";
import { setupApi, SetupRequestError } from "../api/setupApi.js";
import { CompanionSyncSettings } from "./CompanionSyncSettings.js";
import { json, renderSettings, status, unmanaged } from "./settingsTestSupport.js";

const movies: CompanionSyncPair = {
  pin: "a".repeat(64),
  profiles: [{ id: 7, name: "Companion movies" }],
  state: "disabled",
  checkedAt: 1_800_000_000,
  added: 0,
  updated: 0,
  skipped: 0,
  failed: 0,
};
const series: CompanionSyncPair = {
  ...movies,
  pin: "b".repeat(64),
  profiles: [{ id: 7, name: "Companion series" }],
  state: "running",
  added: 23,
  updated: 4,
  skipped: 2,
  failed: 1,
  issues: [{ externalId: 31, title: "Test series", reason: "monitor" }],
};
const page: CompanionSyncPage = {
  enabled: true,
  revision: null,
  options: {},
  pairs: { radarr: movies, sonarr: series },
};
const radarr = { ongoing: true, backfill: false, profileId: 7, pin: movies.pin };
const sonarr = { ongoing: false, backfill: true, profileId: 7, pin: series.pin };
const button = (name: string) => screen.getByRole("button", { name });
const movieToggle = () => screen.findByRole("checkbox", { name: "Sync new Radarr movies" });
const movieProfile = () => screen.getByRole("combobox", { name: "Radarr companion quality profile" });

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens sync separately from inventory and confirms changes to each pair before saving", async () => {
  const options = { radarr, sonarr };
  const fetcher = vi.fn(async (url, init) => {
    if (url === "/api/setup/arr-connections") return json({ editable: true, connections: [], lastResult: null });
    if (url !== "/api/setup/companion-sync") throw new Error("Unexpected request.");
    return init?.method === "PUT" ? json({ options, revision: "saved" }) : json(page);
  });
  vi.stubGlobal("fetch", fetcher);
  renderSettings("plugins");
  fireEvent.click(await screen.findByRole("button", { name: "Manage Arr Automation" }));
  const section = button("Companion catalog sync");
  expect(section).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(section);
  const moviesInput = await movieToggle();
  expect(moviesInput).not.toBeChecked();
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.getByText(/23 added, 4 updated, 2 skipped, 1 failed/)).toBeVisible();
  fireEvent.click(screen.getByText("Review Sonarr sync issues (1)"));
  expect(screen.getByText(/Test series \(TVDB 31\): Check monitoring/)).toBeVisible();
  fireEvent.click(moviesInput);
  const submit = button("Save catalog sync");
  expect(submit).toHaveAttribute("aria-disabled", "true");
  fireEvent.change(movieProfile(), { target: { value: "7" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Backfill existing Sonarr series" }));
  fireEvent.change(screen.getByRole("combobox", { name: "Sonarr companion quality profile" }), {
    target: { value: "7" },
  });
  fireEvent.click(section);
  fireEvent.click(button("Done"));
  fireEvent.click(button("Keep editing"));
  fireEvent.click(section);
  expect(movieProfile()).toHaveDisplayValue("Companion movies");
  fireEvent.click(submit);
  expect(button("Cancel")).toHaveFocus();
  fireEvent.click(button("Cancel"));
  expect(submit).toHaveFocus();
  expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  fireEvent.click(submit);
  const dialog = screen.getByRole("dialog", { name: "Apply catalog sync changes?" });
  expect(dialog).toHaveTextContent("Radarr: new titles only using Companion movies.");
  expect(dialog).toHaveTextContent("Sonarr: existing titles only using Companion series.");
  expect(dialog).toHaveTextContent(/never starts a search or deletes media/);
  expect(dialog).toHaveTextContent(/through RSS/);
  fireEvent.click(button("Confirm catalog sync"));
  expect(await screen.findByText("Catalog sync settings saved.")).toBeVisible();
  expect(submit).toHaveFocus();
  const writes = fetcher.mock.calls.filter(([, init]) => init?.method === "PUT");
  expect(writes).toHaveLength(1);
  expect(writes[0]?.[0]).toBe("/api/setup/companion-sync");
  expect(JSON.parse(writes[0]?.[1]?.body)).toEqual({ options, expectedRevision: null });
  expect(button("Read-only companion inventory")).toHaveAttribute("aria-expanded", "false");
});

it("keeps unsaved choices through refresh failures and requires a new selection for changed connections", async () => {
  const read = vi
    .spyOn(setupApi, "companionSync")
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(page)
    .mockRejectedValueOnce(new Error("offline"));
  const write = vi.spyOn(setupApi, "saveCompanionSync");
  render(<CompanionSyncSettings />);
  await screen.findByText(/Could not load catalog sync/);
  const refresh = button("Refresh sync status");
  refresh.focus();
  fireEvent.click(refresh);
  fireEvent.click(await movieToggle());
  fireEvent.change(movieProfile(), { target: { value: "7" } });
  fireEvent.click(refresh);
  await screen.findByText(/Could not refresh sync status/);
  expect(movieProfile()).toHaveValue("7");
  read.mockResolvedValueOnce({ ...page, pairs: { radarr: { ...movies, state: "review", pin: "c".repeat(64) } } });
  fireEvent.click(refresh);
  await screen.findByText("Sync status refreshed.");
  expect(refresh).toHaveFocus();
  expect(movieProfile()).toHaveValue("");
  expect(movieProfile()).toHaveAccessibleDescription(/connection or profile changed/);
  expect(screen.getByText(/Connect both Sonarr instances/)).toBeVisible();
  expect(button("Save catalog sync")).toHaveAttribute("aria-disabled", "true");
  fireEvent.change(movieProfile(), { target: { value: "7" } });
  expect(button("Save catalog sync")).not.toHaveAttribute("aria-disabled");
  fireEvent.click(button("Reset changes to catalog sync"));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reset changes" }));
  expect(await movieToggle()).not.toBeChecked();
  expect(write).not.toHaveBeenCalled();
});

it("prevents duplicate submissions and never overwrites another administrator's newly saved options", async () => {
  const read = vi
    .spyOn(setupApi, "companionSync")
    .mockResolvedValueOnce({ ...page, options: { radarr }, revision: "old" });
  let reject!: (error: Error) => void;
  const write = vi.spyOn(setupApi, "saveCompanionSync").mockReturnValue(
    new Promise<CompanionSyncSaved>((_, fail) => {
      reject = fail;
    }),
  );
  render(<CompanionSyncSettings />);
  fireEvent.click(await movieToggle());
  const submit = button("Save catalog sync");
  fireEvent.click(submit);
  fireEvent.click(button("Confirm catalog sync"));
  expect(submit).toHaveAttribute("aria-busy", "true");
  fireEvent.click(submit);
  expect(write).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledWith({ expectedRevision: "old", options: {} });
  await act(async () => reject(new SetupRequestError("Conflict", 409)));
  expect(screen.getByRole("alert")).toHaveTextContent(/Refresh sync status before saving/);
  read.mockResolvedValueOnce({ ...page, options: { radarr, sonarr }, revision: "new" });
  fireEvent.click(button("Refresh sync status"));
  await screen.findByText(/Another administrator/);
  expect(submit).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(button("Reset changes to catalog sync"));
  fireEvent.click(button("Reset changes"));
  expect(await movieToggle()).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Backfill existing Sonarr series" })).toBeChecked();
});

it("allows reducing saved scope while Arr Automation is offline, without authorizing new work", async () => {
  const offline = { ...page, enabled: false, pairs: {}, options: { radarr: { ...radarr, backfill: true } } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      json({ managed: true, policyAvailable: true, plugins: [{ ...unmanaged.plugins[1], connection: "offline" }] }),
    ),
  );
  vi.spyOn(setupApi, "companionSync").mockResolvedValue(offline);
  const write = vi.spyOn(setupApi, "saveCompanionSync").mockResolvedValue({ options: { radarr }, revision: "reduced" });
  renderSettings("plugins", vi.fn(), status, false);
  fireEvent.click(await screen.findByRole("button", { name: "Manage Arr Automation" }));
  fireEvent.click(button("Companion catalog sync"));
  const backfill = await screen.findByRole("checkbox", { name: "Backfill existing Radarr movies" });
  expect(movieProfile()).toBeDisabled();
  expect(screen.queryByRole("checkbox", { name: /Sonarr series/ })).toBeNull();
  fireEvent.click(backfill);
  fireEvent.click(button("Save catalog sync"));
  expect(screen.getByText(/keeping the saved profile/)).toBeVisible();
  fireEvent.click(button("Confirm catalog sync"));
  await screen.findByText("Catalog sync settings saved.");
  expect(write).toHaveBeenCalledWith({ options: { radarr }, expectedRevision: null });
  expect(backfill).toBeDisabled();
});
