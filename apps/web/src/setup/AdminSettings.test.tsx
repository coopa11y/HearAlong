import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ArrConnectionSettings, PluginSettings, SetupStatus } from "@hearalong/shared";
import { AdminSettings } from "./AdminSettings.js";
import type { SettingsTab } from "./settingsTabs.js";

const status: SetupStatus = {
  account: { id: "owner", username: "Owner", role: "admin", owner: true },
  mode: "ready",
  locked: false,
  ownerPasswordConfigured: true,
  currentStep: "review",
  completedSteps: ["security", "emby", "access", "media", "companion-audio", "review"],
  draft: {
    ownerName: "Owner",
    emby: { url: "http://emby.test", serverName: "Test Emby", apiKeyConfigured: true },
    access: { userId: "owner", userName: "Owner", allowAllDevices: true, allowedDevices: [] },
    mediaPaths: [{ embyPath: "/media", containerPath: "/media", readable: true }],
    companionAudio: { source: "embedded", pathMappings: [], processingDevice: "auto", minimumConfidence: 0.9 },
    arrIntegration: { enabled: false, sourcePolicy: "keep", retentionDays: 7, automaticRepair: false, companionCandidateLimit: 3, replaceUnhealthyPrimary: false },
    playback: { nextEpisodeBehavior: "always", primaryLanguage: "eng" },
    library: { refreshIntervalMinutes: 360 },
  },
};

const connection = {
  serverName: "Test Emby", users: [{ id: "owner", name: "Owner" }],
  devices: [{ id: "tv", name: "Test TV", shareable: true }], libraries: [{ name: "Movies", paths: ["/media"] }],
};
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json" },
});

const unmanaged: PluginSettings = { managed: false, policyAvailable: true, plugins: [
  { capability: "preparation", name: "Companion Preparation", enabled: true, connection: "ready", pluginId: "hearalong.preparation", support: "official" },
  { capability: "arr", name: "Arr Automation", enabled: true, connection: "ready", pluginId: "hearalong.arr", support: "official" },
] };

function renderSettings(initialTab: SettingsTab = "security", onTabChange = vi.fn(), initial = status, mockPlugins = true) {
  if (mockPlugins) {
    const fetcher = fetch;
    vi.stubGlobal("fetch", vi.fn((...args: Parameters<typeof fetch>) => String(args[0]) === "/api/setup/plugins"
      ? Promise.resolve(json(unmanaged)) : fetcher(...args)));
  }
  function Harness() {
    const [tab, setTab] = useState(initialTab);
    const [current, setStatus] = useState(initial);
    return <AdminSettings status={current} selectedTab={tab} onTabChange={(next) => { onTabChange(next); setTab(next); }}
      onStatus={setStatus} onClose={vi.fn()} onSignedOut={vi.fn(async () => undefined)} />;
  }
  return render(<Harness />);
}

function openSection(title: string) {
  const trigger = screen.getByRole("button", { name: title });
  if (trigger.getAttribute("aria-expanded") === "false") fireEvent.click(trigger);
}

async function openArrSettings() {
  if (!screen.queryByRole("dialog", { name: "Manage Arr Automation" })) {
    const opener = await screen.findByRole("button", { name: "Manage Arr Automation" });
    if (!screen.queryByRole("dialog", { name: "Manage Arr Automation" })) fireEvent.click(opener);
  }
  await screen.findByRole("button", { name: "Radarr and Sonarr" });
  openSection("Radarr and Sonarr");
}

async function openPreparationDialog() {
  const opener = await screen.findByRole("button", { name: "Manage Companion Preparation" });
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole("dialog", { name: "Manage Companion Preparation" }) };
}

describe("tabbed owner settings", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn(async (input) => {
    if (String(input).endsWith("/media-server/options")) return json(connection);
    if (String(input).endsWith("/endings")) return json({ defaultPercentage: null, titles: [] });
    return json({ available: true, configuredPairs: 2, ready: 7, reviewRequired: 0, errors: 0, lastCycle: "2026-11-23T12:00:00.000Z", message: "Audio preparation is healthy." });
  })));
  afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

  it("exposes the administrative sections in an accessible tab layout", async () => {
    const { container } = renderSettings();
    const labels = ["Media servers", "Companion audio", "Users and access", "Plugins", "Library", "Diagnostics"];
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(labels);
    for (const label of labels) {
      const tab = screen.getByRole("tab", { name: label });
      expect(document.getElementById(tab.getAttribute("aria-controls") ?? "")).toBeInTheDocument();
    }
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("runs read-only diagnostics on demand and shows next steps without copying private connection data", async () => {
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async input => {
      const url = String(input);
      if (url === "/api/health") return json({ status: "error", reason: "decoder-unavailable" }, 503);
      if (url === "/api/media-server/health?server=default") return json({ status: "error", error: "do not show this private provider error" }, 503);
      if (url === "/api/setup/plugins") return json(unmanaged);
      throw new Error(`Unexpected request: ${url}`);
    });
    renderSettings("diagnostics", vi.fn(), status, false);
    const tab = screen.getByRole("tab", { name: "Diagnostics" });
    expect(tab).toHaveFocus();
    expect(fetcher).not.toHaveBeenCalled();
    const table = screen.getByRole("table", { name: "Installation checks" });
    expect(within(table).getAllByRole("columnheader").map(header => header.textContent)).toEqual(["Check", "Status", "Last run", "Actions"]);
    const run = screen.getByRole("button", { name: "Run all checks" });
    expect(screen.getAllByText("Not run")).toHaveLength(4);
    run.focus();
    fireEvent.click(run);
    await screen.findByText("Checks complete. 2 passed, 2 need attention, 0 skipped.");
    const firstResult = within(table).getByRole("rowheader", { name: "HearAlong and audio decoder" });
    const copy = screen.getByRole("button", { name: "Copy support summary" });
    expect(copy.compareDocumentPosition(firstResult)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText(/both containers mount the shared decoder socket/)).toBeVisible();
    const decoder = within(firstResult.closest("tr")!);
    expect(decoder.getByText("Needs attention")).toBeVisible();
    expect(decoder.getByText(/both containers mount the shared decoder socket/)).toBeVisible();
    expect(decoder.getByRole("time")).toHaveAttribute("datetime", expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    const media = within(table).getByRole("rowheader", { name: "Test Emby (Emby)" }).closest("tr")!;
    expect(within(media).getByText("Needs attention")).toBeVisible();
    expect(within(within(table).getByRole("rowheader", { name: "Companion Preparation" }).closest("tr")!).getByText("Passed")).toBeVisible();
    expect(run).toHaveFocus();
    expect(fetcher.mock.calls.every(([, init]) => init?.method === undefined)).toBe(true);
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/setup/plugins")).toHaveLength(1);
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    try {
      copy.focus();
      fireEvent.click(copy);
      const report = await screen.findByRole("textbox", { name: "Support summary" });
      expect(report.compareDocumentPosition(firstResult)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(copy).toHaveFocus();
      const value = (report as HTMLTextAreaElement).value;
      expect(value).toContain("Emby connection 1: Needs attention.");
      expect(value).not.toMatch(/emby\.test|Test Emby|private provider error/);
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    fireEvent.click(screen.getByRole("button", { name: "Open Media servers" }));
    expect(screen.getByRole("tab", { name: "Media servers" })).toHaveFocus();
  });

  it("checks only the selected server or plugin and preserves prior results on the page", async () => {
    const fetcher = vi.mocked(fetch).mockImplementation(async input => {
      if (input === "/api/media-server/health?server=secondary") return json({ status: "ok" });
      if (input === "/api/setup/plugins") return json({ ...unmanaged, plugins: [
        unmanaged.plugins[0], { ...unmanaged.plugins[1], enabled: false },
      ] });
      throw new Error(`Unexpected diagnostic request: ${String(input)}`);
    });
    let finish = (_response: Response) => {};
    const secondary = new Promise<Response>(resolve => { finish = resolve; });
    fetcher.mockImplementationOnce(() => secondary);
    renderSettings("diagnostics", vi.fn(), { ...status, mediaServers: [
      { id: "default", provider: "emby", name: "Test Emby", ready: true },
      { id: "secondary", provider: "jellyfin", name: "Test Jellyfin", ready: true },
    ] }, false);
    const check = screen.getByRole("button", { name: "Run check: Test Jellyfin (Jellyfin)" });
    check.focus();
    fireEvent.click(check);
    expect(check).toHaveAttribute("aria-busy", "true");
    fireEvent.click(screen.getByRole("button", { name: "Run all checks" }));
    fireEvent.click(screen.getByRole("button", { name: "Run check: Arr Automation" }));
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/media-server/health?server=secondary"]);
    finish(json({ status: "ok" }));
    expect(await screen.findByText(/Test Jellyfin \(Jellyfin\): Passed/)).toHaveAttribute("role", "status");
    expect(check).toHaveFocus();
    expect(screen.getAllByText("Not run")).toHaveLength(4);

    fireEvent.click(screen.getByRole("button", { name: "Run check: Arr Automation" }));
    expect(await screen.findByText(/Arr Automation: Not checked/)).toHaveAttribute("role", "status");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/media-server/health?server=secondary", "/api/setup/plugins"]);
    expect(screen.getByText("Passed")).toBeVisible();
    expect(screen.getAllByText("Not run")).toHaveLength(3);
  });

  it("allows admin checks without exposing the owner-only plugin endpoint", async () => {
    const fetcher = vi.mocked(fetch).mockImplementation(async () => json({ status: "ok" }));
    const admin: SetupStatus = { ...status, account: { id: "admin", username: "Admin", role: "admin", owner: false } };
    renderSettings("diagnostics", vi.fn(), admin, false);
    fireEvent.click(screen.getByRole("button", { name: "Run all checks" }));
    expect(await screen.findByText("Checks complete. 2 passed, 0 need attention, 0 skipped.")).toBeVisible();
    expect(screen.getByText("Only the HearAlong owner can check plugin status.")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Run check: (Arr Automation|Companion Preparation)/ })).not.toBeInTheDocument();
    expect(fetcher.mock.calls.map(([url]) => url)).not.toContain("/api/setup/plugins");
  });

  it("stacks diagnostic rows on phones without duplicating controls or losing their descriptions", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const fetcher = vi.mocked(fetch).mockImplementation(async () => json({ status: "ok" }));
    renderSettings("diagnostics", vi.fn(), status, false);
    expect(screen.queryByRole("table", { name: "Installation checks" })).not.toBeInTheDocument();
    const list = within(screen.getByRole("list", { name: "Installation checks" }));
    const row = within(list.getByRole("heading", { name: "HearAlong and audio decoder", level: 3 }).closest("li")!);
    expect(row.getByText("Status")).toBeVisible();
    expect(row.getByText("Last run")).toBeVisible();
    expect(row.getByText("Never")).toBeVisible();
    const run = row.getByRole("button", { name: "Run check: HearAlong and audio decoder" });
    expect(run).toHaveAccessibleDescription(/app responds and can reach its decoder/);
    run.focus();
    fireEvent.click(run);
    expect(await row.findByText("Passed")).toBeVisible();
    expect(row.getByRole("time")).toBeVisible();
    expect(run).toHaveFocus();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/health"]);
  });

  it("supports standard arrow-key tab navigation", () => {
    renderSettings();
    const media = screen.getByRole("tab", { name: "Media servers" });
    const companion = screen.getByRole("tab", { name: "Companion audio" });
    expect(media).toHaveFocus();
    fireEvent.keyDown(media, { key: "ArrowDown" });
    expect(companion).toHaveFocus();
    expect(companion).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(companion, { key: "ArrowUp" });
    expect(media).toHaveFocus();
    fireEvent.keyDown(media, { key: "End" });
    const diagnostics = screen.getByRole("tab", { name: "Diagnostics" });
    expect(diagnostics).toHaveFocus();
    fireEvent.keyDown(diagnostics, { key: "Home" });
    expect(media).toHaveFocus();
  });

  it("explains an unconfigured plugin, enables only the connected one, and keeps focus", async () => {
    const initial: PluginSettings = { managed: true, policyAvailable: true, plugins: [
      { ...unmanaged.plugins[0]!, enabled: false },
      { ...unmanaged.plugins[1]!, enabled: false, connection: "missing", pluginId: null, support: null },
    ] };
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
    expect(within(screen.getByRole("region", { name: "Add plugins" })).getByText("hearalong-arr-controller")).toBeVisible();
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== "PUT")).toBe(true);
    const { opener, dialog } = await openPreparationDialog();
    expect(within(dialog).getByRole("heading", { name: "Manage Companion Preparation" })).toHaveFocus();
    const enable = within(dialog).getByRole("button", { name: "Enable Companion Preparation" });
    expect(screen.queryByRole("button", { name: "Preparation settings" })).toBeNull();
    enable.focus();
    fireEvent.click(enable);
    expect(await screen.findByRole("button", { name: "Disable Companion Preparation" })).toHaveFocus();
    expect(screen.getByText("Companion Preparation enabled.")).toHaveAttribute("role", "status");
    expect(screen.getByRole("button", { name: "Preparation settings" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Radarr and Sonarr" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(opener).toHaveFocus();
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "PUT").map(([url]) => url)).toEqual([
      "/api/setup/plugins/preparation",
    ]);
  });

  it("keeps the newer refresh result when the automatic load finishes late", async () => {
    let finish = (_response: Response) => {};
    const old = new Promise<Response>(resolve => { finish = resolve; });
    const updated = { ...unmanaged, managed: true, plugins: [
      { ...unmanaged.plugins[0]!, enabled: false }, unmanaged.plugins[1]!,
    ] };
    const fetcher = vi.mocked(fetch).mockImplementationOnce(() => old)
      .mockImplementationOnce(async () => json(updated));
    renderSettings("plugins", vi.fn(), status, false);
    const refresh = screen.getByRole("button", { name: "Refresh plugin status" });
    refresh.focus();
    fireEvent.click(refresh);
    await within(await screen.findByRole("table", { name: "Installed plugins" })).findByRole("cell", { name: "Connected · Disabled" });
    const signal = fetcher.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(true);
    await act(async () => finish(json(unmanaged)));
    expect(screen.getByRole("cell", { name: "Connected · Disabled" })).toBeVisible();
    expect(refresh).toHaveFocus();
    expect(screen.getByText("Plugin status refreshed.")).toBeVisible();
  });

  it("keeps recognized offline plugins in the table and separates incompatible installs", async () => {
    const settings: PluginSettings = { managed: true, policyAvailable: true, plugins: [
      { ...unmanaged.plugins[0]!, connection: "offline", support: "community" },
      { ...unmanaged.plugins[1]!, connection: "incompatible", pluginId: null, support: null, enabled: false },
    ] };
    vi.mocked(fetch).mockResolvedValueOnce(json(settings));
    renderSettings("plugins", vi.fn(), status, false);
    const table = await screen.findByRole("table", { name: "Installed plugins" });
    expect(within(table).getByRole("cell", { name: "Offline · Enabled" })).toBeVisible();
    expect(within(table).getByRole("cell", { name: "Community / custom" })).toBeVisible();
    expect(within(table).queryByText("Arr Automation")).toBeNull();
    expect(within(screen.getByRole("region", { name: "Needs attention" })).getByText(/incompatible/i)).toBeVisible();
    expect(within(screen.getByRole("region", { name: "Add plugins" })).queryByText(/Arr Automation/)).toBeNull();
    const { dialog } = await openPreparationDialog();
    expect(within(dialog).getByRole("button", { name: "Disable Companion Preparation" })).toBeEnabled();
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

  it("leaves the panel itself out of the tab order", () => {
    renderSettings("library");
    const panel = screen.getByRole("tabpanel", { name: "Library" });
    expect(panel).not.toHaveAttribute("tabindex");
    expect(within(panel).getByRole("button", { name: "Library refresh" })).toHaveProperty("tabIndex", 0);
  });

  it("keeps an account control in the tab order while the list loads", async () => {
    let finishLoading: (response: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation(async (input) => String(input).endsWith("/admin/accounts")
      ? new Promise(resolve => { finishLoading = resolve; }) : json(connection));
    renderSettings("accounts");
    const add = screen.getByRole("button", { name: "Add account" });
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(add).toHaveProperty("tabIndex", 0);
    fireEvent.click(add);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    finishLoading(json([]));
    await waitFor(() => expect(add).not.toHaveAttribute("aria-disabled"));
  });

  it("keeps focus on the phone chooser and makes the current section a named region", () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    renderSettings("companion-audio");
    const chooser = screen.getByRole("combobox", { name: "Settings section" });
    expect(chooser).toHaveFocus();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    fireEvent.change(chooser, { target: { value: "library" } });
    expect(chooser).toHaveFocus();
    expect(screen.getByRole("region", { name: "Library" })).toBeVisible();
  });

  it("keeps disclosure headings navigable and hides collapsed fields without discarding drafts", async () => {
    renderSettings("plugins");
    await openPreparationDialog();
    const heading = await screen.findByRole("heading", { name: "Preparation settings", level: 3 });
    const trigger = within(heading).getByRole("button", { name: "Preparation settings" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(trigger.getAttribute("aria-controls")!)).not.toBeVisible();
    trigger.focus();
    fireEvent.click(trigger);
    expect(trigger).toHaveFocus();
    const confidence = screen.getByRole("spinbutton", { name: "Minimum confidence" });
    expect(confidence).toHaveAccessibleDescription(/Minimum alignment score.*Higher is stricter; the default is 0\.90/);
    fireEvent.change(confidence, { target: { value: "0.85" } });
    fireEvent.click(trigger);
    expect(confidence).not.toBeVisible();
    fireEvent.click(trigger);
    expect(confidence).toHaveValue(0.85);
  });

  it("explains preparation language codes and links to the reference without leaving Settings", async () => {
    renderSettings("plugins");
    await openPreparationDialog();
    openSection("Preparation settings");
    expect(screen.getByRole("textbox", { name: "Preparation language code" }))
      .toHaveAccessibleDescription(/Use a three-letter code, such as eng, spa, or fra.*Look up three-letter language codes/);
    const reference = screen.getByRole("link", { name: "Look up three-letter language codes (opens in a new tab)" });
    expect(reference).toHaveAttribute("href", "https://www.loc.gov/standards/iso639-2/php/English_list.php");
    expect(reference).toHaveAttribute("target", "_blank");
  });

  it("resets a preparation draft and saves settings independently of playback sources", async () => {
    const fetcher = vi.mocked(fetch);
    const saved = { minimumConfidence: 0.93, preparationTrack: { language: "spa", kind: "standard" } } as const;
    fetcher.mockImplementation(async () => json({
      ...status, draft: { ...status.draft, companionAudio: { ...status.draft.companionAudio, ...saved } },
    }));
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
    await waitFor(() => expect(fetcher).toHaveBeenCalledWith("/api/setup/plugins/preparation/settings", expect.objectContaining({
      method: "PUT", body: JSON.stringify(saved),
    })));
  });

  it("tests Jellyfin from the Media server tab without forwarding the previous provider's key", async () => {
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/media-server/test")) {
        expect(JSON.parse(String(init?.body))).toEqual({ provider: "jellyfin", url: "http://jellyfin:8096", apiKey: "new-key" });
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
    expect(await screen.findByText("Connected to Fixture Jellyfin using a trusted, unencrypted HTTP origin.")).toBeVisible();
  });

  it("relinks an existing listener on Jellyfin and keeps focus on the save control", async () => {
    const row = { id: "listener", username: "Visitor", role: "listener", owner: false, enabled: true, needsRelink: true, embyUserId: "old", embyDeviceId: null };
    const owner = { ...status, account: { id: "owner", username: "Owner", role: "admin", owner: true } as const,
      draft: { ...status.draft, emby: { ...status.draft.emby, provider: "jellyfin" as const } } };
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
    fireEvent.click(within(screen.getByRole("dialog", { name: "Manage Visitor" })).getByRole("button", { name: "Close" }));
    expect(manage).toHaveFocus();
  });

  it("uses Emby profiles as the default grant but lets an owner create an independent shared-device listener", async () => {
    const request = vi.mocked(fetch);
    request.mockImplementation(async (input, init) => {
      const route = String(input);
      if (route.endsWith("/media-server/options")) return json({ ...connection, devices: [{ id: "tv", name: "Test TV", shareable: true }] });
      if (init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ username: "Visitor", password: "synthetic-password", role: "listener", embyDeviceId: "tv" });
        return json({ id: "visitor", username: "Visitor", role: "listener", owner: false, enabled: true, embyDeviceId: "tv", embyUserId: null }, 201);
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
    expect(access).toHaveAccessibleDescription(/Emby profile: Follow that profile across devices and browse only titles it can access\./);
    expect(access).toHaveAccessibleDescription(/Linking does not send an approval prompt to the Emby user\./);
    expect(access).toHaveAccessibleDescription(/Shared playback device: Listen to anything played on that device, regardless of the Emby user, without Browse access\./);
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
    fireEvent.click(within(screen.getByRole("dialog", { name: "Manage Visitor" })).getByRole("button", { name: "Close" }));
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("restores the selected settings tab and reports later tab changes", () => {
    const onTabChange = vi.fn();
    renderSettings("library", onTabChange);
    expect(screen.getByRole("tab", { name: "Library" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "Library" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Media servers" }));
    expect(onTabChange).toHaveBeenLastCalledWith("emby");
  });

  it("keeps preparation health out of Settings and supports multiple library pairs", () => {
    renderSettings();
    fireEvent.click(screen.getByRole("tab", { name: "Companion audio" }));
    expect(screen.queryByText("Audio preparation is healthy.")).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Folders for separate files" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Separate files I manage" }));
    const primary = screen.getByLabelText("Primary library folder inside HearAlong");
    expect(document.getElementById(primary.getAttribute("list") ?? "")?.querySelector("option")).toHaveValue("/media");
    expect(screen.getByLabelText("Matching companion folder inside HearAlong")).toHaveAccessibleDescription(/not paths from Sonarr or Radarr/);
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
    const remove = within(added).getByRole("button", { name: "Remove mapping" });
    remove.focus();
    fireEvent.click(remove);
    expect(added).not.toBeInTheDocument();
    expect(add).toHaveFocus();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(screen.getByRole("group", { name: "Path mapping 1" })).toBeVisible();
  });

  it("does not remount edited path fields and allows removing the last device", async () => {
    const initial = { ...status, draft: { ...status.draft, access: { ...status.draft.access, allowAllDevices: false, allowedDevices: ["tv"] } } };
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

  it("saves the existing prepared subfolder when editing a primary folder", async () => {
    const persisted = { embyPath: "/library", containerPath: "/media/movies", alignedAudioGroup: "Movies", readable: true };
    const initial = { ...status, draft: { ...status.draft, mediaPaths: [persisted] } };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input) => String(input).endsWith("/media-server/options") ? json(connection)
      : json({ status: initial, mappings: [persisted] }));
    renderSettings("media", vi.fn(), initial);
    expect(await screen.findByRole("textbox", { name: "Prepared audio subfolder (optional)" })).toHaveValue("Movies");
    fireEvent.change(screen.getByRole("textbox", { name: "Same folder inside HearAlong" }), { target: { value: "/media/new" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Media paths saved for this Emby server.")).toBeVisible();
    const save = fetcher.mock.calls.find(([url]) => String(url).endsWith("/setup/media"))?.[1];
    expect(JSON.parse(String(save?.body))).toEqual({
      mappings: [{ embyPath: "/library", containerPath: "/media/new", alignedAudioGroup: "Movies" }],
    });
  });

  it("edits another server's folders inside Manage without changing the selected server or adding a Library editor", async () => {
    const jellyfin = "a1000000-1000-4000-8000-100000000001";
    const rows = [
      { id: "default", name: "Test Emby", provider: "emby", url: "http://emby.test", ready: true },
      { id: jellyfin, name: "Second library", provider: "jellyfin", url: "http://jellyfin.test", ready: false, nextStep: "media" },
    ] as const;
    const initial: SetupStatus = { ...status, mediaServers: [...rows] };
    const scoped: SetupStatus = { ...initial, draft: { ...initial.draft,
      emby: { provider: "jellyfin", serverName: "Second library", url: rows[1].url, apiKeyConfigured: true },
      mediaPaths: [],
    } };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      expect(url.searchParams.get("server")).toBe(jellyfin);
      if (url.pathname.endsWith("/status")) return json(scoped);
      if (url.pathname.endsWith("/options")) return json({ ...connection, libraries: [{ name: "Films", paths: ["/jellyfin/films"] }] });
      expect(url.pathname).toBe("/api/setup/media");
      const { mappings } = JSON.parse(String(init?.body));
      return json({ mappings, status: { ...scoped, mediaServers: [rows[0], { ...rows[1], ready: true, nextStep: undefined }] } });
    });
    renderSettings("library", vi.fn(), initial);
    expect(screen.queryByRole("button", { name: "Primary media folders" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Media servers" }));
    expect(screen.getByText("Needs folder mapping")).toBeVisible();
    const manage = screen.getByRole("button", { name: "Manage Second library (Jellyfin)" });
    fireEvent.click(manage);
    const dialog = screen.getByRole("dialog", { name: "Manage Second library (Jellyfin)" });
    const folder = await within(dialog).findByRole("textbox", { name: "Path reported by Jellyfin" });
    expect(folder).toHaveValue("/jellyfin/films");
    fireEvent.change(within(dialog).getByLabelText("Same folder inside HearAlong"), { target: { value: "/local/jellyfin" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByText("Media paths saved for this Jellyfin server.")).toBeVisible();
    expect(location.search).not.toContain("server=");
    expect(screen.getByText("Selected media server: Test Emby (Emby)")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(manage).toHaveFocus();
  });

  it("opens old review links in Media servers without showing a setup walkthrough", () => {
    renderSettings("review");
    const panel = screen.getByRole("tabpanel", { name: "Media servers" });
    expect(within(panel).queryByRole("button", { name: "Save configuration" })).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Setup status" })).not.toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Manage Test Emby (Emby)" })).toBeVisible();
  });

  it("tests the saved Emby and Jellyfin connections independently without changing the selected server", async () => {
    const jellyfin = "a1000000-1000-4000-8000-100000000001";
    const initial: SetupStatus = { ...status, mediaServers: [
      { id: "default", name: "Test Emby", provider: "emby", url: "http://emby.test", ready: true },
      { id: jellyfin, name: "Test Jellyfin", provider: "jellyfin", url: "http://jellyfin.test", ready: false },
    ] };
    const oldUrl = location.href;
    history.replaceState(null, "", `/?server=${jellyfin}`);
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async input => String(input).endsWith("server=default")
      ? json({ error: "The server is offline." }, 400) : json(connection));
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
    } finally { history.replaceState(null, "", oldUrl); }
  });

  it.each(["completed", "pending"])("invalidates a %s test when the saved key changes at the same URL", async state => {
    let finishOldTest!: (response: Response) => void;
    const oldTest = new Promise<Response>(resolve => { finishOldTest = resolve; });
    let batchSignal: AbortSignal | null | undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const route = String(input);
      if (route === "/api/setup/media-server/options?server=default") {
        batchSignal = init?.signal;
        return state === "pending" ? oldTest : json(connection);
      }
      if (route === "/api/setup/media-server/options") return json(connection);
      expect(route).toBe("/api/setup/media-server");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toMatchObject({ apiKey: "fixture-replacement", url: "http://emby.test" });
      return json({ status, connection });
    });
    renderSettings("emby", vi.fn(), status, false);
    fireEvent.click(screen.getByRole("button", { name: "Test all media servers" }));
    if (state === "completed") await screen.findByText("Test Emby (Emby): Connection verified.");
    else expect(await screen.findByText("Testing Test Emby (Emby)…")).toBeVisible();

    const manage = screen.getByRole("button", { name: "Manage Test Emby (Emby)" });
    fireEvent.click(manage);
    openSection("Connection");
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "fixture-replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    if (state === "pending") {
      await waitFor(() => expect(batchSignal?.aborted).toBe(true));
      await act(async () => finishOldTest(json(connection)));
    } else await waitFor(() => expect(screen.queryByText("Test Emby (Emby): Connection verified.")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(manage).toHaveFocus();
    expect(screen.queryByText("Test Emby (Emby): Connection verified.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test all media servers" })).not.toHaveAttribute("aria-disabled");
  });

  it("saves independent inventory flags without putting operations in Settings", async () => {
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (_input, init) => {
      if (init?.method === "PUT") return json({ ongoing: true, backfill: false });
      return json({ configured: true, available: true, options: { ongoing: false, backfill: false },
        findings: [{ identity: "tmdb:123", state: "missing" }], next: null });
    });
    renderSettings();
    fireEvent.click(screen.getByRole("tab", { name: "Plugins" }));
    await openArrSettings();
    openSection("Read-only companion inventory");
    const panel = screen.getByRole("dialog", { name: "Manage Arr Automation" });
    const ongoing = await within(panel).findByRole("checkbox", { name: "Monitor ongoing" });
    const backfill = within(panel).getByRole("checkbox", { name: "Backfill" });
    expect(ongoing).not.toBeChecked();
    expect(backfill).not.toBeChecked();
    fireEvent.click(ongoing);
    fireEvent.click(within(panel).getByRole("button", { name: "Save inventory options" }));
    expect(await within(panel).findByText("Inventory options saved. No searches were started.")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith("/api/setup/companion-inventory", expect.objectContaining({
      method: "PUT", body: '{"ongoing":true,"backfill":false}',
    }));
    expect(within(panel).queryByText("tmdb:123: Monitored but missing a companion file")).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "View inventory findings" })).not.toBeInTheDocument();
  });

  it("adds Sonarr without replacing Radarr and waits for controller verification", async () => {
    const radarr: ArrConnectionSettings["connections"] = [
      { role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" },
      { role: "ad_radarr", endpoint: "http://radarr-companion:7878", libraryRoot: "/movies" },
    ];
    let state: ArrConnectionSettings = { editable: true, connections: radarr, lastResult: null };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/arr-connections")) return json({ configured: false, options: {}, findings: [] });
      if (init?.method === "PUT") return json({ revision: "pending" }, 202);
      return json(state);
    });
    renderSettings("arr-integration");
    await openArrSettings();
    const add = await screen.findByRole("button", { name: "Add Arr integration" });
    expect(screen.queryByRole("rowheader", { name: "Sonarr" })).not.toBeInTheDocument();
    fireEvent.click(add);
    const choose = within(screen.getByRole("dialog", { name: "Add Arr integration" }));
    expect(choose.queryByRole("button", { name: "Add Radarr (Movies)" })).not.toBeInTheDocument();
    fireEvent.click(choose.getByRole("button", { name: "Add Sonarr (TV)" }));
    const dialog = screen.getByRole("dialog", { name: "Add Sonarr (TV)" });
    const form = within(dialog);
    expect(form.getByRole("heading", { name: "Add Sonarr (TV)" })).toHaveFocus();
    const reset = form.getByRole("button", { name: "Reset changes to Sonarr connections" });
    const root = form.getByLabelText("Primary Sonarr library root inside this instance");
    fireEvent.change(root, { target: { value: "/unsaved" } });
    fireEvent.click(reset);
    const confirm = () => within(screen.getByRole("dialog", { name: "Reset changes to Sonarr connections?" }));
    fireEvent.click(confirm().getByRole("button", { name: "Cancel" }));
    expect(root).toHaveValue("/unsaved");
    expect(reset).toHaveFocus();
    fireEvent.click(reset);
    fireEvent.click(confirm().getByRole("button", { name: "Reset changes" }));
    expect(root).toHaveValue("");
    expect(reset).toHaveFocus();
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    const fixtureCredential = "fixture".padEnd(24, "0");
    for (const [label, service] of [["Primary Sonarr", "sonarr"], ["Companion Sonarr", "sonarr-companion"]] as const) {
      fireEvent.change(within(dialog).getByLabelText(`${label} URL`), { target: { value: `http://${service}:8989` } });
      fireEvent.change(within(dialog).getByLabelText(`${label} library root inside this instance`), { target: { value: "/series" } });
      fireEvent.change(within(dialog).getByLabelText(`${label} API key`), { target: { value: fixtureCredential } });
    }
    const save = form.getByRole("button", { name: "Save changes" });
    fireEvent.click(save);
    expect(await form.findByText("Arr connections queued for verification. No searches were started.")).toBeVisible();
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(form.getByLabelText("Primary Sonarr API key")).toHaveValue("");
    const write = fetcher.mock.calls.find(([input, init]) => String(input).endsWith("/arr-connections") && init?.method === "PUT");
    expect(JSON.parse(String(write?.[1]?.body))).toEqual({ kind: "sonarr", expectedRevision: null, roles: {
      primary_sonarr: { endpoint: "http://sonarr:8989", libraryRoot: "/series", key: fixtureCredential },
      ad_sonarr: { endpoint: "http://sonarr-companion:8989", libraryRoot: "/series", key: fixtureCredential },
    } });
    state = { ...state, lastResult: { revision: "pending", result: "applied" }, connections: [...radarr,
      { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" },
      { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/series" },
    ] };
    fireEvent.click(form.getByRole("button", { name: "Refresh connection status" }));
    expect(await form.findByText("Arr connections verified and saved.")).toBeVisible();
    expect(root).toHaveValue("/series");
    fireEvent.change(root, { target: { value: "/updated" } });
    fireEvent.click(save);
    expect(await form.findByText("Arr connections queued for verification. No searches were started.")).toBeVisible();
    const latest = fetcher.mock.calls.filter(([, init]) => init?.method === "PUT").at(-1)?.[1];
    expect(JSON.parse(String(latest?.body))).toMatchObject({ kind: "sonarr", expectedRevision: "pending" });
    fireEvent.click(form.getByRole("button", { name: "Done" }));
    const manage = screen.getByRole("button", { name: "Manage Sonarr (TV)" });
    await waitFor(() => expect(manage).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Add Arr integration" })).not.toBeInTheDocument();
    const radarrRow = screen.getByRole("row", { name: /Radarr Movies/ });
    expect(within(radarrRow).getByRole("cell", { name: "Configured" })).toBeVisible();
    expect(within(radarrRow).getByRole("cell", { name: "http://radarr:7878" })).toBeVisible();
    expect(within(radarrRow).getByRole("cell", { name: "http://radarr-companion:7878" })).toBeVisible();
  });

  it("tests saved Arr pairs sequentially without submitting keys or a settings update", async () => {
    const connections: ArrConnectionSettings["connections"] = [
      { role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" },
      { role: "ad_radarr", endpoint: "http://radarr-companion:7878", libraryRoot: "/staging" },
      { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" },
      { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/staging" },
    ];
    const fetcher = vi.mocked(fetch);
    let release = (_reply: Response) => {};
    const radarr = new Promise<Response>(resolve => { release = resolve; });
    fetcher.mockImplementation(async (input, init) => {
      const path = new URL(String(input), location.origin).pathname;
      if (path.endsWith("/arr-connections")) return json({ editable: true, canTest: true, connections, lastResult: null });
      if (!path.endsWith("/arr-connections/test")) return json({ configured: false, options: {}, findings: [] });
      if (JSON.parse(String(init?.body)).kind === "radarr") return radarr;
      return json({ results: [{ role: "primary_sonarr", status: "passed" }, { role: "ad_sonarr", status: "authentication" }] });
    });
    renderSettings("arr-integration");
    await openArrSettings();
    const button = await screen.findByRole("button", { name: "Test all Arr connections" });
    button.focus();
    fireEvent.click(button);
    await screen.findByText("Testing Radarr…");
    expect(button).toHaveAttribute("aria-disabled", "true");
    const probes = () => fetcher.mock.calls.filter(([, init]) => init?.method);
    fireEvent.click(button);
    expect(probes()).toHaveLength(1);
    release(json({ error: "Controller unavailable." }, 409));
    expect(await screen.findByText("Radarr: Could not verify. Controller unavailable.")).toBeVisible();
    expect(screen.getByText("Companion Sonarr: The application did not accept the API key.")).toBeVisible();
    expect(button).toHaveFocus();
    expect(probes().map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body))])).toEqual([
      ["/api/setup/arr-connections/test", "POST", { kind: "radarr", roles: {
        primary_radarr: { endpoint: connections[0]?.endpoint, libraryRoot: "/movies", key: "" },
        ad_radarr: { endpoint: connections[1]?.endpoint, libraryRoot: "/staging", key: "" },
      } }],
      ["/api/setup/arr-connections/test", "POST", { kind: "sonarr", roles: {
        primary_sonarr: { endpoint: connections[2]?.endpoint, libraryRoot: "/series", key: "" },
        ad_sonarr: { endpoint: connections[3]?.endpoint, libraryRoot: "/staging", key: "" },
      } }],
    ]);
  });

  it("shows connection details but no key editor when the Arr controller is unavailable", async () => {
    vi.mocked(fetch).mockImplementation(async (input) => String(input).endsWith("/arr-connections")
      ? json({ editable: false, lastResult: null, connections: [{ role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" }] })
      : json({ configured: false, options: {}, findings: [] }));
    renderSettings("arr-integration");
    await openArrSettings();
    const manage = await screen.findByRole("button", { name: "Manage Radarr (Movies)" });
    const table = within(screen.getByRole("table", { name: "Arr connections" }));
    expect(screen.queryByRole("button", { name: "Test all Arr connections" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Arr integration" })).toHaveAttribute("aria-disabled", "true");
    expect(table.getByRole("columnheader", { name: "Primary URL" })).toBeVisible();
    expect(table.getByRole("columnheader", { name: "Companion URL" })).toBeVisible();
    const radarr = within(table.getByRole("row", { name: /Radarr Movies/ }));
    expect(radarr.getByRole("cell", { name: "Not set" })).toBeVisible();
    expect(screen.getByText("Needs companion connection")).toBeVisible();
    fireEvent.click(manage);
    const dialog = within(screen.getByRole("dialog", { name: "Manage Radarr (Movies)" }));
    expect(dialog.getByText("http://radarr:7878 · Library root: /movies")).toBeVisible();
    expect(dialog.queryByLabelText(/API key/)).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Done" }));
    expect(manage).toHaveFocus();
  });

  it("does not rebase an open Arr draft when a different admin saves", async () => {
    const primary = { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" } as const;
    const companion = { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/series" } as const;
    let state: ArrConnectionSettings = { editable: true, connections: [primary, companion], lastResult: { revision: "original", result: "applied" } };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/arr-connections")) return json({ configured: false, options: {}, findings: [] });
      if (init?.method === "PUT") return json({ error: "Arr settings changed in another tab." }, 409);
      return json(state);
    });
    renderSettings("arr-integration");
    await openArrSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Manage Sonarr (TV)" }));
    const dialog = within(screen.getByRole("dialog", { name: "Manage Sonarr (TV)" }));
    const refresh = dialog.getByRole("button", { name: "Refresh connection status" });
    const root = dialog.getByLabelText("Companion Sonarr library root inside this instance");
    fireEvent.change(root, { target: { value: "/unsaved" } });
    state = { ...state, pendingRevision: "external", pendingStage: "claimed" };
    fireEvent.click(refresh);
    expect(await dialog.findByText(/Controller is verifying the edit/)).toBeVisible();
    state = { editable: true, connections: [primary, { ...companion, libraryRoot: "/external" }],
      lastResult: { revision: "external", result: "applied" } };
    fireEvent.click(refresh);
    expect(await dialog.findByText("Arr connections were updated in another session.")).toBeVisible();
    expect(root).toHaveValue("/unsaved");
    fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Arr settings changed in another tab.");
    const write = fetcher.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ expectedRevision: "original" });
  });

  it("announces manual Arr refresh success even when nothing changed, and reports a failed request", async () => {
    const stable = { editable: true, canTest: true, connections: [], lastResult: null };
    const fetcher = vi.mocked(fetch);
    let reply = Promise.resolve(Response.json(stable));
    fetcher.mockImplementation(async input => String(input).endsWith("/arr-connections")
      ? reply : Response.json({}));
    renderSettings("arr-integration");
    await openArrSettings();
    await screen.findByText("No Arr integrations configured.");
    const refresh = screen.getByRole("button", { name: "Refresh connection status" });
    let release = (_response: Response) => {};
    reply = new Promise(resolve => { release = resolve; });
    refresh.focus();
    fireEvent.click(refresh);
    expect(screen.getByText("Refreshing connection status…")).toHaveAttribute("role", "status");
    expect(refresh).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(refresh);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/arr-connections"))).toHaveLength(2);
    release(Response.json(stable));
    expect(await screen.findByText("Connection status refreshed. The Arr controller is online.")).toHaveAttribute("role", "status");
    expect(refresh).toHaveFocus();
    reply = Promise.resolve(Response.json({ error: "Fixture unavailable" }, { status: 503 }));
    fireEvent.click(refresh);
    expect(await screen.findByText("Could not refresh connection status. Try again.")).toHaveAttribute("role", "status");
    expect(refresh).toHaveFocus();
  });
});
