import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ManagedAccount, PlexLinkStatus } from "@hearalong/shared";
import { afterEach, expect, it, vi } from "vitest";
import { setupApi } from "../api/setupApi.js";
import { AccountPassword } from "../setup/AccountPassword.js";
import { SettingsDisclosure } from "../setup/SettingsDisclosure.js";
import { AccountActions, CreateAccount, RelinkListener } from "./AccountForms.js";

const listener: ManagedAccount = {
  id: "fixture",
  role: "listener",
  username: "Guest",
  owner: false,
  enabled: true,
  embyUserId: null,
  embyDeviceId: null,
};
const options = {
  serverName: "Test",
  users: [],
  libraries: [],
  devices: [{ id: "device", name: "Den", listenerEligible: true, shareable: true }],
};
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const type = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it.each(["create", "relink"])(
  "invalidates stale Plex verification on %s and submits only the current grant",
  async flow => {
    vi.spyOn(setupApi, "startPlexLink").mockResolvedValue({
      challenge: "challenge",
      url: "https://app.plex.tv/auth#?code=demo",
    });
    let finish!: (status: PlexLinkStatus) => void;
    const pending = new Promise<PlexLinkStatus>(resolve => {
      finish = resolve;
    });
    vi.spyOn(setupApi, "checkPlexLink")
      .mockResolvedValueOnce({ status: "verified", profileName: "Former" })
      .mockReturnValueOnce(pending);
    const create = vi.spyOn(setupApi, "createAccount").mockResolvedValue(listener);
    const link = vi.spyOn(setupApi, "linkListener").mockResolvedValue(listener);
    const complete = vi.fn();
    if (flow === "create") {
      render(
        <CreateAccount
          canCreateAdmin
          serverLabel="Den"
          options={options}
          plex
          providerName="Plex"
          onCreated={complete}
        />,
      );
      type("New username", "Guest");
      type("New password", "synthetic-fixture");
    } else {
      render(<RelinkListener account={listener} options={options} plex providerName="Plex" onChanged={complete} />);
      click("Change playback access for Guest");
    }
    const submit = screen.getByRole("button", { name: flow === "create" ? "Create account" : "Save listener access" });
    click("Prepare Plex sign-in");
    fireEvent.click(await screen.findByRole("button", { name: "Check Plex sign-in" }));
    await screen.findByText(/Verified Plex profile: Former/);
    expect(submit).not.toHaveAttribute("aria-disabled");
    click("Check Plex sign-in");
    expect(submit).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByText(/Verified Plex profile: Former/)).toBeNull();
    fireEvent.click(submit);
    expect(link).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    await act(async () => finish({ status: "pending" }));
    expect(submit).toHaveAttribute("aria-disabled", "true");
    type("Grant playback access by", "device");
    type("Shared playback device", "device");
    await act(async () => {
      fireEvent.click(submit);
    });
    expect(complete).toHaveBeenCalledOnce();
    if (flow === "create")
      expect(create).toHaveBeenCalledWith({
        username: "Guest",
        password: "synthetic-fixture",
        role: "listener",
        embyDeviceId: "device",
      });
    else expect(link).toHaveBeenCalledWith("fixture", { embyDeviceId: "device" });
  },
);

it("clears password and confirmation fields whenever a sensitive disclosure closes", () => {
  render(
    <>
      <SettingsDisclosure title="Change password">
        <AccountPassword />
      </SettingsDisclosure>
      <AccountActions account={listener} remembered onChanged={vi.fn()} />
    </>,
  );
  const cases = [
    ["Change password", "Current password", "New password"],
    ["Reset password for Guest on all servers", "Temporary password for Guest", "Your current administrator password"],
  ] as const;
  for (const [section, first, second] of cases) {
    click(section);
    type(first, "synthetic-fixture");
    type(second, "synthetic-fixture");
    click(section);
    click(section);
    expect(screen.getByLabelText(first)).toHaveValue("");
    expect(screen.getByLabelText(second)).toHaveValue("");
  }
});

it("blocks submission with no eligible profiles or devices", () => {
  render(
    <RelinkListener
      account={listener}
      providerName="Jellyfin"
      plex={false}
      onChanged={vi.fn()}
      options={{ ...options, devices: [{ id: "excluded", name: "Offline", shareable: true, listenerEligible: false }] }}
    />,
  );
  click("Change playback access for Guest");
  const submit = screen.getByRole("button", { name: "Save listener access" });
  expect(screen.getByText(/No profiles available/)).toBeVisible();
  expect(submit).toHaveAttribute("aria-disabled", "true");
  type("Grant playback access by", "device");
  expect(screen.getByText(/No eligible devices/)).toBeVisible();
  expect(submit).toHaveAttribute("aria-disabled", "true");
});
