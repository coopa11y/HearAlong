import type { SetupStatus } from "@hearalong/shared";
import { AudioSourcesSettings } from "./AudioSourcesSettings.js";
import { MediaServerSettings } from "./MediaServerSettings.js";
import { LibrarySchedule } from "../settings/LibrarySchedule.js";
import { SecurityStep } from "./SecurityStep.js";
import type { SettingsTab } from "./settingsTabs.js";
import type { ServerSetupSection } from "./MediaServerManageDialog.js";
import { AccountsSettings } from "../account/AccountsSettings.js";
import { PluginSettingsPanel } from "./PluginSettingsPanel.js";
import { SearchScheduleSettings } from "./SearchScheduleSettings.js";
import { DiagnosticsSettings } from "../diagnostics/DiagnosticsSettings.js";

export function SettingsTabContent({
  tab,
  status,
  serverSection,
  openArr,
  onStatus,
  onTabChange,
}: {
  tab: SettingsTab;
  status: SetupStatus;
  serverSection?: ServerSetupSection | undefined;
  openArr?: boolean | undefined;
  onStatus: (status: SetupStatus, section?: "library") => void;
  onTabChange: (tab: SettingsTab) => void;
}) {
  const draft = status.draft;
  const provider = status.readiness?.provider ?? draft.emby.provider;
  switch (tab) {
    case "security":
      return (
        <SecurityStep
          locked={false}
          initialOwnerName={draft.ownerName}
          ownerPasswordConfigured={status.ownerPasswordConfigured}
          onUnlocked={onStatus}
          onComplete={onStatus}
        />
      );
    case "emby":
      return (
        <MediaServerSettings
          status={status}
          initialSection={serverSection}
          onAccounts={() => onTabChange("accounts")}
          onComplete={onStatus}
        />
      );
    case "companion-audio":
      return (
        <AudioSourcesSettings initial={draft.companionAudio} primaryMappings={draft.mediaPaths} onComplete={onStatus} />
      );
    case "library":
      return (
        <LibrarySchedule initial={draft.library.refreshIntervalMinutes} onSaved={next => onStatus(next, "library")} />
      );
    case "accounts":
      return (
        <AccountsSettings
          key={JSON.stringify([provider, draft.emby.url, draft.emby.serverIdentity, draft.access])}
          policy={draft.access}
          provider={provider}
          server={draft.emby.serverName}
          account={status.account}
        />
      );
    case "plugins":
      if (status.account?.role !== "admin") return null;
      if (status.account.owner) return <PluginSettingsPanel status={status} onStatus={onStatus} openArr={openArr} />;
      return (
        <div className="settings-scope">
          <h3>Scheduled searches</h3>
          <p>
            Manage the shared search schedule for companion Radarr and Sonarr. Ask the owner to enable Arr Automation,
            configure connections or change inventory settings.
          </p>
          <SearchScheduleSettings key={status.account.id} connected />
        </div>
      );
    case "diagnostics":
      return <DiagnosticsSettings status={status} onTabChange={onTabChange} />;
    case "arr-integration":
    case "playback":
    case "access":
    case "media":
    case "history":
    case "review":
      return null;
  }
}
