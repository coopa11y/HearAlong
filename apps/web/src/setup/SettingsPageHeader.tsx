import { useState } from "react";
import { setupAction, type SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { SaveInitialConfiguration } from "./SaveInitialConfiguration.js";
import { StepError } from "./SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";
import type { SettingsTab } from "./settingsTabs.js";

const nextSteps = {
  connection: {
    tab: "emby",
    destination: "Media servers",
    hint: "Select Add media server and enter its address and credential.",
  },
  access: {
    tab: "emby",
    destination: "Media servers",
    hint: "Select Manage beside your media server, then choose the playback profile and devices.",
  },
  folders: {
    tab: "emby",
    destination: "Media servers",
    hint: "Select Manage beside your media server and map its primary media folders.",
  },
  "audio-sources": {
    tab: "companion-audio",
    destination: "Companion audio",
    hint: "Open Audio sources and save where HearAlong should look for companion audio.",
  },
} as const;

export function SettingsPageHeader({
  status,
  hasNavigation,
  selectedTab,
  onTabChange,
  onClose,
  onStatus,
  onSignedOut,
}: {
  status: SetupStatus;
  hasNavigation: boolean;
  selectedTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  onStatus: (status: SetupStatus) => void;
  onSignedOut: () => Promise<void>;
}) {
  const initialConfiguration = status.mode === "setup";
  const selectedId = selectedMediaServer();
  const selected = status.mediaServers?.find(server => server.id === selectedId);
  const unfinished = !initialConfiguration && selected && !selected.ready && selected.id !== "default";
  const action = setupAction(status, selectedId);
  const tokenLibrary =
    status.readiness?.serverId === selectedId && status.readiness.capabilities?.libraryAccess === "token";
  const next = action && action !== "finish" && action !== "owner" ? nextSteps[action] : null;
  const setupUnlocked = initialConfiguration && !status.locked && status.ownerPasswordConfigured;
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setError(null);
    try {
      await setupApi.logout();
      await onSignedOut();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "HearAlong could not sign out.");
    } finally {
      setSigningOut(false);
    }
  }

  return (
    <>
      <header className="settings-header">
        <div>
          <h1 tabIndex={-1} data-product-view-title>
            Settings
          </h1>
        </div>
        <div className="settings-header-actions">
          {!status.locked && !hasNavigation ? (
            <PendingButton
              className="setup-text-button"
              pending={signingOut}
              pendingLabel="Signing out…"
              onClick={() => void signOut()}
            >
              Sign out
            </PendingButton>
          ) : null}
          {!initialConfiguration ? (
            <button className="setup-secondary" type="button" onClick={onClose}>
              Close settings
            </button>
          ) : null}
          {setupUnlocked && action === "finish" ? <SaveInitialConfiguration onSaved={onStatus} /> : null}
        </div>
      </header>
      {unfinished ? (
        <div className="setup-next-step">
          <p role="status">
            Finish setting up {selected.name} in Media servers before listening or granting access. Close settings to
            return to the default server.
          </p>
          {selectedTab !== "emby" ? (
            <button type="button" className="setup-secondary" onClick={() => onTabChange("emby")}>
              Open Media servers
            </button>
          ) : null}
        </div>
      ) : null}
      {setupUnlocked && next ? (
        <div className="setup-next-step">
          <p role="status">
            <strong>Next:</strong>{" "}
            {action === "access" && tokenLibrary
              ? "Select Manage beside your media server, then confirm library access and choose playback devices."
              : next.hint}
          </p>
          {selectedTab !== next.tab ? (
            <button type="button" className="setup-secondary" onClick={() => onTabChange(next.tab)}>
              Open {next.destination}
            </button>
          ) : null}
        </div>
      ) : null}
      <StepError message={error} />
    </>
  );
}
