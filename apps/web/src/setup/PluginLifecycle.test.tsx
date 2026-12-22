import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { PluginSettings } from "@hearalong/shared";
import { status, json, unmanaged, renderSettings } from "./settingsTestSupport.js";
import { openSection, openPreparationDialog, registerSettingsFixture } from "./adminSettingsFixture.js";

describe("Plugin Lifecycle", () => {
  registerSettingsFixture();

  it("explains an unconfigured plugin, enables only the connected one, and keeps focus", async () => {
    const initial: PluginSettings = {
      managed: true,
      policyAvailable: true,
      plugins: [
        { ...unmanaged.plugins[0]!, enabled: false },
        { ...unmanaged.plugins[1]!, enabled: false, connection: "missing", pluginId: null, support: null },
      ],
    };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (String(input) === "/api/setup/plugins") return json(initial);
      if (String(input) === "/api/setup/plugins/preparation" && init?.method === "PUT") {
        return json({ ...initial, plugins: [{ ...initial.plugins[0]!, enabled: true }, initial.plugins[1]] });
      }
      throw new Error(`Unexpected fixture request: ${String(input)}`);
    });
    renderSettings("plugins", vi.fn(), status, false);
    const table = await screen.findByRole("table", { name: "Installed plugins" });
    expect(within(table).getByRole("rowheader", { name: "Companion Preparation" })).toBeVisible();
    expect(within(table).getByRole("cell", { name: "Official" })).toBeVisible();
    expect(within(table).queryByRole("rowheader", { name: "Arr Automation" })).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Add plugins" })).getByText("hearalong-arr-controller"),
    ).toBeVisible();
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== "PUT")).toBe(true);
    const { opener, dialog } = await openPreparationDialog();
    expect(within(dialog).getByRole("heading", { name: "Manage Companion Preparation" })).toHaveFocus();
    const enable = within(dialog).getByRole("switch", { name: "Companion Preparation", checked: false });
    expect(screen.queryByRole("button", { name: "Preparation settings" })).toBeNull();
    enable.focus();
    fireEvent.click(enable);
    expect(await screen.findByRole("switch", { name: "Companion Preparation", checked: true })).toHaveFocus();
    expect(enable).toHaveAccessibleDescription("Changes take effect immediately.");
    expect(screen.getByRole("button", { name: "Preparation settings" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Radarr and Sonarr" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(opener).toHaveFocus();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT").map(([url]) => url)).toEqual([
      "/api/setup/plugins/preparation",
    ]);
  });

  it("keeps the last confirmed plugin state and focus if a slow write fails", async () => {
    let finish = (_response: Response) => {};
    const pending = new Promise<Response>(resolve => {
      finish = resolve;
    });
    const fetcher = vi
      .mocked(fetch)
      .mockResolvedValueOnce(json({ ...unmanaged, managed: true }))
      .mockImplementationOnce(() => pending);
    renderSettings("plugins", vi.fn(), status, false);
    const { dialog } = await openPreparationDialog();
    const toggle = within(dialog).getByRole("switch", { name: "Companion Preparation", checked: true });
    toggle.focus();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-busy", "true");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
    await act(async () =>
      finish(new Response(JSON.stringify({ error: "Unable to save plugin policy." }), { status: 503 })),
    );
    expect(within(dialog).getByRole("alert")).not.toBeEmptyDOMElement();
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle).not.toHaveAttribute("aria-disabled");
    expect(toggle).toHaveFocus();
  });

  it("keeps the newer refresh result when the automatic load finishes late", async () => {
    let finish = (_response: Response) => {};
    const old = new Promise<Response>(resolve => {
      finish = resolve;
    });
    const updated = {
      ...unmanaged,
      managed: true,
      plugins: [{ ...unmanaged.plugins[0]!, enabled: false }, unmanaged.plugins[1]!],
    };
    const fetcher = vi
      .mocked(fetch)
      .mockImplementationOnce(() => old)
      .mockImplementationOnce(async () => json(updated));
    renderSettings("plugins", vi.fn(), status, false);
    const refresh = screen.getByRole("button", { name: "Refresh plugin status" });
    refresh.focus();
    fireEvent.click(refresh);
    await within(await screen.findByRole("table", { name: "Installed plugins" })).findByRole("cell", {
      name: "Connected · Disabled",
    });
    const signal = fetcher.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(true);
    await act(async () => finish(json(unmanaged)));
    expect(screen.getByRole("cell", { name: "Connected · Disabled" })).toBeVisible();
    expect(refresh).toHaveFocus();
    expect(screen.getByText("Plugin status refreshed.")).toBeVisible();
  });

  it("keeps recognized offline plugins in the table and separates incompatible installs", async () => {
    const settings: PluginSettings = {
      managed: true,
      policyAvailable: true,
      plugins: [
        { ...unmanaged.plugins[0]!, connection: "offline", support: "community" },
        { ...unmanaged.plugins[1]!, connection: "incompatible", pluginId: null, support: null, enabled: false },
      ],
    };
    vi.mocked(fetch).mockResolvedValueOnce(json(settings));
    renderSettings("plugins", vi.fn(), status, false);
    const table = await screen.findByRole("table", { name: "Installed plugins" });
    expect(within(table).getByRole("cell", { name: "Offline · Enabled" })).toBeVisible();
    expect(within(table).getByRole("cell", { name: "Community / custom" })).toBeVisible();
    expect(within(table).queryByText("Arr Automation")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Needs attention" })).getByText(/incompatible/i)).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Add plugins" })).queryByText(/Arr Automation/)).toBeNull();
    const { dialog } = await openPreparationDialog();
    expect(within(dialog).getByRole("switch", { name: "Companion Preparation", checked: true })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(within(dialog).queryByRole("button", { name: "Preparation settings" })).not.toBeInTheDocument();
  });

  it("keeps the plugin controls out of Media servers and Companion audio", () => {
    renderSettings("emby");
    expect(screen.queryByRole("button", { name: "Radarr and Sonarr" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Companion audio" }));
    openSection("Audio sources");
    expect(screen.getByRole("checkbox", { name: "Tracks prepared by HearAlong" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Preparation settings" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Advanced ending rules" })).not.toBeInTheDocument();
  });

  it("explains preparation language codes and links to the reference without leaving Settings", async () => {
    renderSettings("plugins");
    await openPreparationDialog();
    openSection("Preparation settings");
    expect(screen.getByRole("textbox", { name: "Preparation language code" })).toHaveAccessibleDescription(
      /Use a three-letter code, such as eng, spa, or fra.*Look up three-letter language codes/,
    );
    const reference = screen.getByRole("link", { name: "Look up three-letter language codes (opens in a new tab)" });
    expect(reference).toHaveAttribute("href", "https://www.loc.gov/standards/iso639-2/php/English_list.php");
    expect(reference).toHaveAttribute("target", "_blank");
  });

  it("resets a preparation draft and saves settings independently of playback sources", async () => {
    const fetcher = vi.mocked(fetch);
    const saved = { minimumConfidence: 0.93, preparationTrack: { language: "spa", kind: "standard" } } as const;
    fetcher.mockImplementation(async () =>
      json({
        ...status,
        draft: { ...status.draft, companionAudio: { ...status.draft.companionAudio, ...saved } },
      }),
    );
    renderSettings("plugins");
    await openPreparationDialog();
    fireEvent.click(await screen.findByRole("button", { name: "Preparation settings" }));
    const language = screen.getByRole("textbox", { name: "Preparation language code" });
    const confidence = screen.getByRole("spinbutton", { name: "Minimum confidence" });
    const type = screen.getByRole("combobox", { name: "Preparation track type" });
    const edit = () => {
      fireEvent.change(language, { target: { value: "spa" } });
      fireEvent.change(confidence, { target: { value: "0.93" } });
      fireEvent.change(type, { target: { value: "standard" } });
    };
    edit();
    fireEvent.click(screen.getByRole("button", { name: "Reset changes to preparation settings" }));
    const reset = within(screen.getByRole("dialog", { name: "Reset changes to preparation settings?" }));
    fireEvent.click(reset.getByRole("button", { name: "Reset changes" }));
    expect(language).toHaveValue("eng");
    expect(confidence).toHaveValue(0.9);
    expect(type).toHaveValue("description");
    expect(fetcher).not.toHaveBeenCalled();
    edit();
    fireEvent.click(screen.getByRole("button", { name: "Save preparation settings" }));
    await waitFor(() =>
      expect(fetcher).toHaveBeenCalledWith(
        "/api/setup/plugins/preparation/settings",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify(saved),
        }),
      ),
    );
  });

  it("keeps preparation health out of Settings and supports multiple library pairs", () => {
    renderSettings();
    fireEvent.click(screen.getByRole("tab", { name: "Companion audio" }));
    expect(screen.queryByText("Audio preparation is healthy.")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Folders for separate files" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Separate files I manage" }));
    const primary = screen.getByLabelText("Primary library folder inside HearAlong");
    expect(document.getElementById(primary.getAttribute("list") ?? "")?.querySelector("option")).toHaveValue("/media");
    expect(screen.getByLabelText("Matching companion folder inside HearAlong")).toHaveAccessibleDescription(
      /not paths from Sonarr or Radarr/,
    );
    expect(screen.getByRole("checkbox", { name: "Tracks in my media files" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Tracks prepared by HearAlong" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Add another path pair" }));
    expect(screen.getByRole("group", { name: "Path pair 2" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^(Back|Continue)$/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Library" }));
    expect(screen.queryByRole("group", { name: "Path pair 2" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Companion audio" }));
    expect(screen.getByRole("checkbox", { name: "Separate files I manage" })).toBeChecked();
    expect(screen.getByRole("group", { name: "Path pair 2" })).toBeInTheDocument();
  });

  it("links to the prepared storage guide without presenting a storage setting", () => {
    renderSettings("companion-audio");
    openSection("Audio sources");
    const link = screen.getByRole("link", { name: "prepared audio storage guide (opens in a new tab)" });
    expect(link).toHaveAttribute("href", "/docs/prepared-audio-storage.html");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByText(/No storage setup is needed with the default Docker volume/)).toBeVisible();
    expect(screen.queryByText(/Prepared audio location:/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Tracks prepared by HearAlong" }));
    expect(link).not.toBeInTheDocument();
  });
});
