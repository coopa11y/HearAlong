import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { describe, expect, it, vi } from "vitest";
import type { SetupStatus } from "@hearalong/shared";
import { status, connection, json, renderSettings } from "./settingsTestSupport.js";
import { openSection, registerSettingsFixture } from "./adminSettingsFixture.js";

describe("Server Management", () => {
  registerSettingsFixture();

  it("tests Jellyfin from the Media server tab without forwarding the previous provider's key", async () => {
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/media-server/test")) {
        expect(JSON.parse(String(init?.body))).toEqual({
          provider: "jellyfin",
          url: "http://jellyfin:8096",
          apiKey: "new-key",
        });
        return json({ ...connection, serverName: "Fixture Jellyfin" });
      }
      return json({ available: false, issues: [] });
    });
    renderSettings("emby");
    fireEvent.click(screen.getByRole("button", { name: "Manage Test Emby (Emby)" }));
    openSection("Connection");
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "old-key" } });
    const provider = screen.getByRole("combobox", { name: "Media server type" });
    provider.focus();
    fireEvent.change(provider, { target: { value: "jellyfin" } });
    expect(provider).toHaveFocus();
    expect(screen.getByLabelText("API key")).toHaveValue("");
    const url = screen.getByLabelText("Jellyfin server URL");
    expect(url).toHaveAccessibleDescription(/http:\/\/jellyfin:8096/);
    fireEvent.change(url, { target: { value: "http://jellyfin:8096" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "new-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    expect(
      await screen.findByText("Connected to Fixture Jellyfin using a trusted, unencrypted HTTP origin."),
    ).toBeVisible();
  });

  it("relinks an existing listener on Jellyfin and keeps focus on the save control", async () => {
    const row = {
      id: "listener",
      username: "Visitor",
      role: "listener",
      owner: false,
      enabled: true,
      needsRelink: true,
      embyUserId: "old",
      embyDeviceId: null,
    };
    const owner = {
      ...status,
      account: { id: "owner", username: "Owner", role: "admin", owner: true } as const,
      draft: { ...status.draft, emby: { ...status.draft.emby, provider: "jellyfin" as const } },
    };
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const route = String(input);
      if (route.endsWith("/media-server/options")) return json(connection);
      if (route.endsWith("/listener/grant")) {
        expect(init?.method).toBe("PUT");
        expect(JSON.parse(String(init?.body))).toEqual({ embyUserId: "owner" });
        return json({ ...row, needsRelink: false, embyUserId: "owner" });
      }
      return json([row]);
    });
    renderSettings("accounts", vi.fn(), owner);
    expect(await screen.findByText("Not linked to the current media server.")).toBeVisible();
    const manage = screen.getByRole("button", { name: "Manage Visitor" });
    fireEvent.click(manage);
    const disclosure = await screen.findByRole("button", { name: "Change playback access for Visitor" });
    fireEvent.click(disclosure);
    const panel = document.getElementById(disclosure.getAttribute("aria-controls")!)!;
    fireEvent.change(within(panel).getByRole("combobox", { name: "Jellyfin profile" }), { target: { value: "owner" } });
    const save = within(panel).getByRole("button", { name: "Save listener access" });
    save.focus();
    fireEvent.click(save);
    expect(await screen.findByText("Linked Visitor to Jellyfin. They must sign in again.")).toBeVisible();
    expect(save).toHaveFocus();
    expect(screen.queryByText("Not linked to the current media server.")).not.toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Manage Visitor" })).getByRole("button", { name: "Close" }),
    );
    expect(manage).toHaveFocus();
  });

  it("uses Emby profiles as the default grant but lets an owner create an independent shared-device listener", async () => {
    const request = vi.mocked(fetch);
    request.mockImplementation(async (input, init) => {
      const route = String(input);
      if (route.endsWith("/media-server/options"))
        return json({ ...connection, devices: [{ id: "tv", name: "Test TV", shareable: true }] });
      if (init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({
          username: "Visitor",
          password: "synthetic-password",
          role: "listener",
          embyDeviceId: "tv",
        });
        return json(
          {
            id: "visitor",
            username: "Visitor",
            role: "listener",
            owner: false,
            enabled: true,
            embyDeviceId: "tv",
            embyUserId: null,
          },
          201,
        );
      }
      return json([]);
    });
    const owner = { ...status, account: { id: "owner", username: "Owner", role: "admin", owner: true } as const };
    const { container } = renderSettings("accounts", vi.fn(), owner);
    const addAccount = await screen.findByRole("button", { name: "Add account" });
    fireEvent.click(addAccount);
    expect(await screen.findByRole("combobox", { name: "Emby profile" })).toBeVisible();
    const access = screen.getByRole("combobox", { name: "Grant playback access by" });
    const guidance = document.getElementById(access.getAttribute("aria-describedby") ?? "");
    expect(guidance).toBeVisible();
    expect(access).toHaveAccessibleDescription(
      /Emby profile: Follow that profile across devices and browse only titles it can access\./,
    );
    expect(access).toHaveAccessibleDescription(/Linking does not send an approval prompt to the Emby user\./);
    expect(access).toHaveAccessibleDescription(
      /Shared playback device: Listen to anything played on that device, regardless of the Emby user, without Browse access\./,
    );
    fireEvent.change(access, { target: { value: "device" } });
    expect(guidance).toBeVisible();
    await waitFor(() => expect(screen.getByRole("option", { name: "Test TV" })).toBeInTheDocument());
    fireEvent.change(screen.getByRole("combobox", { name: "Shared playback device" }), { target: { value: "tv" } });
    fireEvent.change(screen.getByRole("textbox", { name: "New username" }), { target: { value: "Visitor" } });
    fireEvent.change(screen.getByLabelText("New password"), { target: { value: "synthetic-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Create account" }));
    expect(await screen.findByText("Created account for Visitor.")).toBeVisible();
    expect(addAccount).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Manage Visitor" }));
    expect(screen.getByRole("button", { name: "Disable Visitor on all servers" })).toBeVisible();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Manage Visitor" })).getByRole("button", { name: "Close" }),
    );
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("discards unsaved credentials when closing the media server dialog and restores focus", () => {
    renderSettings("emby");
    const trigger = screen.getByRole("button", { name: "Manage Test Emby (Emby)" });
    const openEditor = () => {
      fireEvent.click(trigger);
      openSection("Connection");
    };
    openEditor();
    const dialog = screen.getByRole("dialog", { name: "Manage Test Emby (Emby)" });
    expect(within(dialog).getByRole("heading", { name: "Manage Test Emby (Emby)" })).toHaveFocus();
    fireEvent.change(screen.getByLabelText("Emby server URL"), { target: { value: "http://new-emby.test" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "fake-key" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(trigger).toHaveFocus();
    openEditor();
    expect(screen.getByLabelText("Emby server URL")).toHaveValue("http://emby.test");
    expect(screen.getByLabelText("API key")).toHaveValue("");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
  });

  it("retries a failed options read only on request and restores focus", async () => {
    let optionReads = 0;
    vi.mocked(fetch).mockImplementation(async input => {
      expect(String(input)).toContain("/media-server/options");
      return ++optionReads === 1 ? json({ error: "Options are temporarily unavailable." }, 503) : json(connection);
    });
    renderSettings("emby", vi.fn(), status, false);
    fireEvent.click(screen.getByRole("button", { name: "Manage Test Emby (Emby)" }));
    const profiles = await screen.findByRole("button", { name: "Profiles and devices" });
    fireEvent.click(profiles);
    openSection("Primary media folders");
    const retry = await screen.findByRole("button", { name: "Retry media server options" });
    expect(screen.getByRole("alert")).toHaveTextContent("Options are temporarily unavailable.");
    expect(optionReads).toBe(1);
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByRole("radio", { name: "Owner" })).toBeVisible();
    expect(profiles).toHaveFocus();
    expect(optionReads).toBe(2);
  });

  it("cancels the options read when the dialog closes and fetches afresh", async () => {
    const signals: AbortSignal[] = [];
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      expect(String(input)).toContain("/media-server/options");
      const signal = init?.signal;
      if (!signal) throw new Error("The options request was not cancellable.");
      signals.push(signal);
      if (signals.length > 1) return json(connection);
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    renderSettings("emby", vi.fn(), status, false);
    const manage = screen.getByRole("button", { name: "Manage Test Emby (Emby)" });
    fireEvent.click(manage);
    await waitFor(() => expect(signals).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(signals[0]?.aborted).toBe(true);
    expect(manage).toHaveFocus();
    fireEvent.click(manage);
    fireEvent.click(await screen.findByRole("button", { name: "Profiles and devices" }));
    expect(await screen.findByRole("radio", { name: "Owner" })).toBeVisible();
    expect(signals).toHaveLength(2);
  });

  it("returns focus to Add path mapping without saving when a mapping is removed", async () => {
    renderSettings("media");
    const add = await screen.findByRole("button", { name: "Add path mapping" });
    fireEvent.click(add);
    const added = screen.getByRole("group", { name: "Path mapping 2" });
    const remove = within(added).getByRole("button", { name: /^Remove mapping \d+$/ });
    remove.focus();
    fireEvent.click(remove);
    expect(added).not.toBeInTheDocument();
    expect(add).toHaveFocus();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(screen.getByRole("group", { name: "Path mapping 1" })).toBeVisible();
  });

  it("does not remount edited path fields and allows removing the last device", async () => {
    const initial = {
      ...status,
      draft: { ...status.draft, access: { ...status.draft.access, allowAllDevices: false, allowedDevices: ["tv"] } },
    };
    renderSettings("media", vi.fn(), initial);
    const field = await screen.findByRole("textbox", { name: "Path reported by Emby" });
    field.focus();
    fireEvent.change(field, { target: { value: "/media/movies" } });
    expect(field).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Primary media folders" }));
    openSection("Profiles and devices");
    const device = await screen.findByRole("checkbox", { name: "Test TV" });
    expect(device).toBeChecked();
    fireEvent.click(device);
    expect(device).not.toBeChecked();
    openSection("Primary media folders");
    expect(screen.getByRole("textbox", { name: "Path reported by Emby" })).toBe(field);
    expect(field).toHaveValue("/media/movies");
  });

  it("tests the saved Emby and Jellyfin connections independently without changing the selected server", async () => {
    const jellyfin = "a1000000-1000-4000-8000-100000000001";
    const initial: SetupStatus = {
      ...status,
      mediaServers: [
        { id: "default", name: "Test Emby", provider: "emby", url: "http://emby.test", ready: true },
        { id: jellyfin, name: "Test Jellyfin", provider: "jellyfin", url: "http://jellyfin.test", ready: false },
      ],
    };
    const oldUrl = location.href;
    history.replaceState(null, "", `/?server=${jellyfin}`);
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async input =>
      String(input).endsWith("server=default") ? json({ error: "The server is offline." }, 400) : json(connection),
    );
    try {
      renderSettings("emby", vi.fn(), initial);
      const add = screen.getByRole("button", { name: "Add media server" });
      const test = screen.getByRole("button", { name: "Test all media servers" });
      const manage = screen.getByRole("button", { name: "Manage Test Emby (Emby)" });
      expect(add.nextElementSibling).toBe(test);
      expect(test.compareDocumentPosition(manage)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      test.focus();
      fireEvent.click(test);
      expect(await screen.findByText("Test Emby (Emby): Could not verify. The server is offline.")).toBeVisible();
      expect(screen.getByText("Test Jellyfin (Jellyfin): Connection verified.")).toBeVisible();
      expect(test).toHaveFocus();
      expect(location.search).toBe(`?server=${jellyfin}`);
      expect(fetcher.mock.calls.map(([input, init]) => [input, init?.method, init?.body])).toEqual([
        ["/api/setup/media-server/options?server=default", undefined, undefined],
        [`/api/setup/media-server/options?server=${jellyfin}`, undefined, undefined],
      ]);
      expect(fetcher.mock.calls.every(([, init]) => init?.signal instanceof AbortSignal)).toBe(true);
    } finally {
      history.replaceState(null, "", oldUrl);
    }
  });
});
