import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ManagedAccount } from "@hearalong/shared";
import { setupApi, SetupRequestError } from "../api/setupApi.js";
import { connection, renderSettings, status } from "./settingsTestSupport.js";
import { AccessStep } from "./AccessStep.js";
import { ArrIntegrationSettings } from "./ArrIntegrationSettings.js";
import { EndingRuleSettings } from "./EndingRuleSettings.js";
import { ListeningHistory } from "./ListeningHistory.js";

const button = (name: string) => screen.getByRole("button", { name });
const listener = (username: string): ManagedAccount => ({
  id: username,
  username,
  enabled: true,
  role: "listener",
  owner: false,
  embyUserId: null,
  embyDeviceId: "private-a",
});
const duplicateDevices = {
  ...connection,
  devices: [
    { id: "private-b", name: "Den", shareable: true, listenerEligible: false },
    { id: "private-a", name: "Den", shareable: true },
    { id: "private-c", name: "Den", shareable: true },
  ],
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("never substitutes a missing profile or drops unknown devices until explicitly removed", async () => {
  const save = vi.spyOn(setupApi, "access").mockResolvedValue(status);
  render(
    <AccessStep
      options={duplicateDevices}
      initialUserId="missing"
      initialAllowAll={false}
      initialDevices={["private-a", "no-longer-reported"]}
      onComplete={vi.fn()}
    />,
  );
  const submit = button("Save changes");
  expect(screen.getByText(/selected profile is unavailable/)).toBeVisible();
  const owner = screen.getByRole("radio", { name: "Owner" });
  expect(owner).not.toBeChecked();
  fireEvent.click(owner);
  expect(submit).toHaveAttribute("aria-disabled", "true");
  const missing = screen.getByRole("checkbox", { name: "Saved device 1 (unavailable)" });
  expect(missing).toBeChecked();
  fireEvent.click(missing);
  fireEvent.click(button("Reset changes to profiles and devices"));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reset changes" }));
  expect(owner).not.toBeChecked();
  fireEvent.click(submit);
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(owner);
  fireEvent.click(screen.getByRole("checkbox", { name: /Saved device/ }));
  fireEvent.click(submit);
  expect(await screen.findByText("Changes saved.")).toBeVisible();
  expect(save).toHaveBeenCalledWith("owner", false, ["private-a"], undefined);
});

it("retries profiles from a new listener draft and blocks excluded devices without showing IDs", async () => {
  vi.spyOn(setupApi, "accounts").mockResolvedValue([listener("Alex")]);
  vi.spyOn(setupApi, "options").mockRejectedValueOnce(new Error("network")).mockResolvedValue(duplicateDevices);
  const create = vi.spyOn(setupApi, "createAccount").mockResolvedValue(listener("Taylor"));
  renderSettings("accounts", vi.fn(), {
    ...status,
    draft: {
      ...status.draft,
      access: { ...status.draft.access, allowAllDevices: false, allowedDevices: ["private-a", "private-b"] },
    },
  });
  await screen.findByText("Alex");
  fireEvent.click(button("Add account"));
  const username = screen.getByLabelText("New username");
  fireEvent.change(username, { target: { value: "Taylor" } });
  fireEvent.change(screen.getByLabelText("New password"), { target: { value: "synthetic-password" } });
  fireEvent.change(screen.getByLabelText("Grant playback access by"), { target: { value: "device" } });
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Retry profiles and devices" }));
  const permitted = await screen.findByRole("option", { name: "Den (device 1)" });
  expect(permitted).not.toBeDisabled();
  expect(screen.getByRole("option", { name: /Den \(device 2\)/ })).toBeDisabled();
  expect(screen.getByRole("option", { name: /Den \(device 3\)/ })).toBeDisabled();
  expect(screen.getByText("Shared device: Den (device 1)")).toBeVisible();
  expect(document.body).not.toHaveTextContent("private-");
  expect(username).toHaveValue("Taylor");
  fireEvent.change(screen.getByLabelText("Shared playback device"), { target: { value: "private-a" } });
  fireEvent.click(button("Create account"));
  await screen.findByText("Created account for Taylor.");
  expect(create).toHaveBeenCalledWith(expect.objectContaining({ embyDeviceId: "private-a" }));
});

it("does not replay a previous account's success after closing or changing records", async () => {
  vi.spyOn(setupApi, "accounts")
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue([listener("Alex"), listener("Sam")]);
  vi.spyOn(setupApi, "options").mockResolvedValue(duplicateDevices);
  vi.spyOn(setupApi, "changeAccount").mockResolvedValue({ ...listener("Alex"), enabled: false });
  renderSettings("accounts");
  const retry = await screen.findByRole("button", { name: "Retry accounts" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() => expect(button("Add account")).toHaveFocus());
  fireEvent.click(button("Manage Alex"));
  fireEvent.click(button("Disable Alex on all servers"));
  await screen.findByText("Alex disabled.");
  fireEvent.click(button("Close"));
  expect(screen.queryByText("Alex disabled.")).toBeNull();
  fireEvent.click(button("Manage Sam"));
  expect(screen.queryByText("Alex disabled.")).toBeNull();
});

it("retries history and inventory independently, distinguishing errors from empty results", async () => {
  vi.spyOn(setupApi, "listeningHistory").mockRejectedValueOnce(new Error("network")).mockResolvedValue([]);
  vi.spyOn(setupApi, "companionInventory")
    .mockRejectedValueOnce(new Error("network"))
    .mockResolvedValue({
      configured: true,
      available: true,
      options: { ongoing: true, backfill: false },
      findings: [],
      next: null,
    });
  render(
    <>
      <ListeningHistory />
      <ArrIntegrationSettings />
    </>,
  );
  const history = await screen.findByRole("button", { name: "Retry listening history" });
  expect(screen.queryByText("No listening history yet.")).toBeNull();
  const retry = await screen.findByRole("button", { name: "Retry inventory" });
  retry.focus();
  fireEvent.click(retry);
  const monitor = await screen.findByRole("checkbox", { name: "Monitor ongoing" });
  expect(monitor).toHaveFocus();
  expect(monitor).toBeChecked();
  fireEvent.click(monitor);
  fireEvent.click(history);
  expect(await screen.findByText("No listening history yet.")).toBeVisible();
  expect(monitor).not.toBeChecked();
});

it("retries ending rules and protects a newer edit on save, Escape and Done", async () => {
  vi.spyOn(setupApi, "endingRules").mockRejectedValueOnce(new Error("network")).mockResolvedValue({
    defaultPercentage: 92,
    titles: [],
  });
  let finish!: () => void;
  vi.spyOn(setupApi, "saveEndingRule").mockReturnValue(
    new Promise<void>(resolve => {
      finish = resolve;
    }),
  );
  render(<EndingRuleSettings />);
  fireEvent.click(await screen.findByRole("button", { name: "Retry ending rules" }));
  fireEvent.click(await screen.findByRole("button", { name: "Edit global ending rule" }));
  const input = screen.getByLabelText("Global ending percentage");
  fireEvent.change(input, { target: { value: "93" } });
  fireEvent.click(button("Save global ending rule"));
  fireEvent.change(input, { target: { value: "94" } });
  finish();
  await screen.findByText("Newer edits are not saved.");
  const dialog = screen.getByRole("dialog", { name: "Edit global ending rule" });
  fireEvent(dialog, new Event("cancel", { cancelable: true }));
  fireEvent.click(button("Keep editing"));
  expect(input).toHaveValue(94);
  fireEvent.click(button("Done"));
  fireEvent.click(button("Discard changes"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(/Allow an unverified ending after 93%/)).toBeVisible();
});

it("retains related drafts on a credential refresh and asks before changing the server", async () => {
  const same = { ...status, draft: { ...status.draft, emby: { ...status.draft.emby, serverIdentity: "A" } } };
  const options = vi.spyOn(setupApi, "options").mockResolvedValue(connection);
  const save = vi.spyOn(setupApi, "emby").mockResolvedValue({ status: same, connection });
  renderSettings("media", vi.fn(), same);
  const path = await screen.findByLabelText("Same folder inside HearAlong");
  fireEvent.change(path, { target: { value: "/draft" } });
  fireEvent.click(button("Profiles and devices"));
  const permission = await screen.findByRole("checkbox", { name: /Allow every/ });
  fireEvent.click(permission);
  fireEvent.click(button("Connection"));
  const key = screen.getByLabelText("API key");
  fireEvent.change(key, { target: { value: "synthetic" } });
  const submit = within(key.closest("form")!).getByRole("button", { name: "Save changes" });
  fireEvent.click(submit);
  await waitFor(() => expect(options).toHaveBeenCalledTimes(2));
  expect(path).toHaveValue("/draft");
  expect(permission).not.toBeChecked();
  const challenge = new SetupRequestError("Replacing this connection removes listener access.", 409, "replacement-id");
  save.mockRejectedValueOnce(challenge).mockRejectedValueOnce(challenge);
  fireEvent.change(key, { target: { value: "synthetic-other" } });
  fireEvent.click(submit);
  const confirm = await screen.findByRole("dialog", { name: "Replace media server?" });
  expect(confirm).toHaveAccessibleDescription(/removes listener access/);
  expect(confirm).toHaveTextContent(/relink listeners in Users and access/);
  expect(button("Keep editing")).toHaveFocus();
  fireEvent.click(button("Keep editing"));
  expect(save).toHaveBeenCalledTimes(2);
  expect(path).toHaveValue("/draft");
  expect(key).toHaveValue("synthetic-other");
  fireEvent.click(submit);
  fireEvent.click(await screen.findByRole("button", { name: "Replace connection" }));
  expect(await screen.findByText(/Connection replaced\./)).toBeVisible();
  expect(save).toHaveBeenLastCalledWith(
    expect.objectContaining({ replacementConfirmation: "replacement-id" }),
    undefined,
  );
});

it("does not move the user away from another control when a history clear finishes", async () => {
  let finish!: () => void;
  vi.spyOn(setupApi, "listeningHistory").mockResolvedValue([
    { itemId: "one", title: "Example", subtitle: null, listenedAt: "2026-01-01T12:00:00Z" },
  ]);
  vi.spyOn(setupApi, "clearListeningHistory").mockReturnValue(
    new Promise<void>(resolve => {
      finish = resolve;
    }),
  );
  render(
    <>
      <ListeningHistory />
      <button type="button">Other settings</button>
    </>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Clear listening history" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear all entries" }));
  const other = screen.getByRole("button", { name: "Other settings" });
  other.focus();
  await act(async () => finish());
  expect(other).toHaveFocus();
  expect(screen.getByText("No listening history yet.")).toBeVisible();
});
