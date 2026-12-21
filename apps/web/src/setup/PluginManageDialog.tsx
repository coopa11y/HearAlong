import type { RefObject } from "react";
import type { PluginSettings, PluginStatus, SetupStatus } from "@hearalong/shared";
import { PendingButton } from "../components/PendingButton.js";
import { useDraftGuard } from "./useDraftGuard.js";
import { SettingsDialog, DraftPrompt } from "./SettingsDialog.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";
import { ArrConnections } from "./ArrConnections.js";
import { ArrIntegrationSettings } from "./ArrIntegrationSettings.js";
import { PreparationPluginSettings } from "./PreparationPluginSettings.js";
import { EndingRuleSettings } from "./EndingRuleSettings.js";
import { pluginState, pluginSupport } from "./pluginPresentation.js";

export function PluginManageDialog({ plugin, settings, status, onStatus, opener, pending, blocked, message, error, onToggle, onClose }: {
  plugin: PluginStatus; settings: PluginSettings; status: SetupStatus; onStatus: (status: SetupStatus) => void;
  opener: RefObject<HTMLElement | null>; pending: boolean; blocked: boolean; message: string; error: string;
  onToggle: () => void; onClose: () => void;
}) {
  const edits = useDraftGuard();
  return <SettingsDialog closeHint="Save changes in each section before selecting Done." title={`Manage ${plugin.name}`} onClose={onClose} returnFocusRef={opener}
    focusFallback={`[data-plugin-manage="${plugin.capability}"], #plugin-refresh-status`} closePlacement="footer" closeLabel="Done">
    <DraftPrompt {...edits} />
    <div className="plugin-manage-summary" data-settings-draft={pending ? "saving" : undefined}>
      <p>{pluginSupport(plugin)}. {pluginState(plugin, settings.managed)}.</p>
      {plugin.pluginId ? <p className="field-hint">Plugin ID: {plugin.pluginId}</p> : null}
      {settings.managed ? <p className="field-hint">Enabling or disabling this plugin takes effect immediately.</p> : null}
      {settings.managed ? <PendingButton className="setup-secondary" pending={pending} pendingLabel="Saving plugin setting…"
        blocked={blocked || !settings.policyAvailable || (!plugin.enabled && plugin.connection !== "ready")}
        onClick={event => edits.guard(event.currentTarget.closest("dialog"), onToggle, "Disabling this plugin will discard unsaved changes.")}>{`${plugin.enabled ? "Disable" : "Enable"} ${plugin.name}`}</PendingButton> : null}
      <div role="status" className={message ? "setup-success" : undefined}>{message}</div>
      <div role="alert">{error ? <p className="setup-error">{error}</p> : null}</div>
    </div>
    {(!settings.managed || plugin.enabled) && plugin.connection !== "ready" ?
      <p>Options are unavailable while the plugin is offline. Check the deployment, then refresh plugin status.</p> : null}
    {(!settings.managed || plugin.enabled) && plugin.connection === "ready" ?
      <PluginOptions plugin={plugin} status={status} onStatus={onStatus} /> : null}
  </SettingsDialog>;
}

function PluginOptions({ plugin, status, onStatus }: {
  plugin: PluginStatus; status: SetupStatus; onStatus: (status: SetupStatus) => void;
}) {
  return plugin.capability === "arr" ? <div id="section-arr-integration">
    <SettingsDisclosure title="Radarr and Sonarr" active>
      <ArrConnections />
      <SettingsDisclosure title="Read-only companion inventory" headingLevel={4}>
        <ArrIntegrationSettings />
      </SettingsDisclosure>
    </SettingsDisclosure>
  </div> : <>
    <SettingsDisclosure title="Preparation settings">
      <PreparationPluginSettings initial={status.draft.companionAudio} onComplete={onStatus} />
    </SettingsDisclosure>
    <SettingsDisclosure title="Advanced ending rules" description="Set global and per-title timing allowances.">
      <EndingRuleSettings />
    </SettingsDisclosure>
  </>;
}
