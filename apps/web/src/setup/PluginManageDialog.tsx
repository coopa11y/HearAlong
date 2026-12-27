import { useId, type RefObject } from "react";
import type { PluginSettings, PluginStatus, SetupStatus } from "@hearalong/shared";
import { SettingSwitch } from "../components/SettingSwitch.js";
import { useDraftGuard } from "./useDraftGuard.js";
import { SettingsDialog, DraftPrompt } from "./SettingsDialog.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";
import { ArrConnections } from "./ArrConnections.js";
import { ArrIntegrationSettings } from "./ArrIntegrationSettings.js";
import { CompanionSyncSettings } from "./CompanionSyncSettings.js";
import { SearchScheduleSettings } from "./SearchScheduleSettings.js";
import { PreparationPluginSettings } from "./PreparationPluginSettings.js";
import { EndingRuleSettings } from "./EndingRuleSettings.js";
import { pluginState, pluginSupport } from "./pluginPresentation.js";

export function PluginManageDialog({
  plugin,
  settings,
  status,
  onStatus,
  opener,
  pending,
  blocked,
  error,
  onToggle,
  onClose,
}: {
  plugin: PluginStatus;
  settings: PluginSettings;
  status: SetupStatus;
  onStatus: (status: SetupStatus) => void;
  opener: RefObject<HTMLElement | null>;
  pending: boolean;
  blocked: boolean;
  error: string;
  onToggle: () => void;
  onClose: () => void;
}) {
  const edits = useDraftGuard();
  const hint = useId();
  const connected = (!settings.managed || plugin.enabled) && plugin.connection === "ready";
  return (
    <SettingsDialog
      closeHint="Save changes in each section before selecting Done."
      title={`Manage ${plugin.name}`}
      onClose={onClose}
      returnFocusRef={opener}
      focusFallback={`[data-plugin-manage="${plugin.capability}"], #plugin-refresh-status`}
      closePlacement="footer"
      closeLabel="Done"
    >
      <DraftPrompt {...edits} />
      <div className="plugin-manage-summary" data-settings-draft={pending ? "saving" : undefined}>
        <p>
          {pluginSupport(plugin)}. {pluginState(plugin, settings.managed)}.
        </p>
        {plugin.pluginId ? <p className="field-hint">Plugin ID: {plugin.pluginId}</p> : null}
        {settings.managed ? (
          <>
            <p id={hint} className="field-hint">
              Changes take effect immediately.
              {plugin.capability === "arr" && !plugin.enabled
                ? " Turning this on resumes saved catalog sync options. Review them and any scheduled searches below first."
                : null}
            </p>
            <SettingSwitch
              label={plugin.name}
              checked={plugin.enabled}
              describedBy={hint}
              pending={pending}
              blocked={blocked || !settings.policyAvailable || (!plugin.enabled && plugin.connection !== "ready")}
              onToggle={button =>
                edits.guard(button.closest("dialog"), onToggle, "Changing this plugin will discard unsaved changes.")
              }
            />
          </>
        ) : null}
        <div role="alert">{error ? <p className="setup-error">{error}</p> : null}</div>
      </div>
      {(!settings.managed || plugin.enabled) && plugin.connection !== "ready" ? (
        <p>The plugin is offline. Check the deployment, then refresh plugin status.</p>
      ) : null}
      {connected ? <PluginOptions plugin={plugin} status={status} onStatus={onStatus} /> : null}
      {plugin.capability === "arr" ? (
        <ArrAutomationOptions connected={connected} admin={status.account?.role === "admin"} />
      ) : null}
    </SettingsDialog>
  );
}

function ArrAutomationOptions({ connected, admin }: { connected: boolean; admin: boolean }) {
  return (
    <>
      <SettingsDisclosure
        key={connected ? "connected" : "inactive"}
        title="Companion catalog sync"
        description="Review which titles to add to companion Radarr or Sonarr."
      >
        <CompanionSyncSettings connected={connected} />
      </SettingsDisclosure>
      {admin ? (
        <SettingsDisclosure
          key={connected ? "schedule-connected" : "schedule-inactive"}
          title="Scheduled searches"
          description="Review when companion Radarr or Sonarr can search for missing files."
        >
          <SearchScheduleSettings connected={connected} />
        </SettingsDisclosure>
      ) : null}
    </>
  );
}

function PluginOptions({
  plugin,
  status,
  onStatus,
}: {
  plugin: PluginStatus;
  status: SetupStatus;
  onStatus: (status: SetupStatus) => void;
}) {
  return plugin.capability === "arr" ? (
    <div id="section-arr-integration">
      <SettingsDisclosure
        title="Radarr and Sonarr"
        description="Manage and test primary and companion connections."
        active
      >
        <ArrConnections />
      </SettingsDisclosure>
      <SettingsDisclosure
        title="Read-only companion inventory"
        description="Monitor new titles or check the existing library without starting searches."
      >
        <ArrIntegrationSettings />
      </SettingsDisclosure>
    </div>
  ) : (
    <>
      <SettingsDisclosure
        title="Preparation settings"
        description="Choose the language, track type and timing confidence."
        summary={preparationSummary(status.draft.companionAudio)}
      >
        <PreparationPluginSettings initial={status.draft.companionAudio} onComplete={onStatus} />
      </SettingsDisclosure>
      <SettingsDisclosure title="Advanced ending rules" description="Set global and per-title timing allowances.">
        <EndingRuleSettings />
      </SettingsDisclosure>
    </>
  );
}

function preparationSummary(audio: SetupStatus["draft"]["companionAudio"]) {
  const track = audio.preparationTrack;
  if (!track) return undefined;
  const kind = track.kind === "description" ? "Audio description" : "Regular audio";
  return `${track.language} · ${kind} · Minimum confidence ${audio.minimumConfidence.toFixed(2)}`;
}
