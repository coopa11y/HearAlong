import { render } from "@testing-library/react";
import { useState } from "react";
import { vi } from "vitest";
import type { PluginSettings, SetupStatus } from "@hearalong/shared";
import { AdminSettings } from "./AdminSettings.js";
import type { SettingsTab } from "./settingsTabs.js";

export const status: SetupStatus = {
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
    companionAudio: { source: "embedded", pathMappings: [], processingDevice: "cpu", minimumConfidence: 0.9 },
    arrIntegration: {
      enabled: false,
      sourcePolicy: "keep",
      retentionDays: 7,
      automaticRepair: false,
      companionCandidateLimit: 3,
      replaceUnhealthyPrimary: false,
    },
    playback: { nextEpisodeBehavior: "always", primaryLanguage: "eng" },
    library: { refreshIntervalMinutes: 360 },
  },
};

export const connection = {
  serverName: "Test Emby",
  users: [{ id: "owner", name: "Owner" }],
  devices: [{ id: "tv", name: "Test TV", shareable: true }],
  libraries: [{ name: "Movies", paths: ["/media"] }],
};
export const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export const unmanaged: PluginSettings = {
  managed: false,
  policyAvailable: true,
  plugins: [
    {
      capability: "preparation",
      name: "Companion Preparation",
      enabled: true,
      connection: "ready",
      pluginId: "hearalong.preparation",
      support: "official",
    },
    {
      capability: "arr",
      name: "Arr Automation",
      enabled: true,
      connection: "ready",
      pluginId: "hearalong.arr",
      support: "official",
    },
  ],
};

export function renderSettings(
  initialTab: SettingsTab = "security",
  onTabChange = vi.fn(),
  initial = status,
  mockPlugins = true,
) {
  if (mockPlugins) {
    const fetcher = fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn((...args: Parameters<typeof fetch>) =>
        String(args[0]) === "/api/setup/plugins" ? Promise.resolve(json(unmanaged)) : fetcher(...args),
      ),
    );
  }
  function Harness() {
    const [tab, setTab] = useState(initialTab);
    const [current, setStatus] = useState(initial);
    return (
      <AdminSettings
        status={current}
        selectedTab={tab}
        onTabChange={next => {
          onTabChange(next);
          setTab(next);
        }}
        onStatus={setStatus}
        onClose={vi.fn()}
        onSignedOut={vi.fn(async () => undefined)}
      />
    );
  }
  return render(<Harness />);
}
