import { useState } from "react";
import { setupSteps, type SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SaveInitialConfiguration } from "./SaveInitialConfiguration.js";
import { StepError } from "./SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";
import type { SettingsTab } from "./settingsTabs.js";

const nextSteps = {
  emby: { tab: "emby", destination: "Media servers", hint: "Select Add media server and enter its address and credential." },
  access: { tab: "emby", destination: "Media servers", hint: "Select Manage beside your media server, then choose the playback profile and devices." },
  media: { tab: "emby", destination: "Media servers", hint: "Select Manage beside your media server and map its primary media folders." },
  "companion-audio": { tab: "companion-audio", destination: "Companion audio", hint: "Open Audio sources and save where HearAlong should look for companion audio." },
} as const;

export function SettingsPageHeader({ status, hasNavigation, selectedTab, onTabChange, onClose, onStatus, onSignedOut }: {
  status: SetupStatus;
  hasNavigation: boolean;
  selectedTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onClose: () => void;
  onStatus: (status: SetupStatus) => void;
  onSignedOut: () => Promise<void>;
}) {
  const initialConfiguration = status.mode === "setup";
  const incomplete = setupSteps.find(step => step !== "review" && !status.completedSteps.includes(step));
  const next = incomplete && incomplete !== "review" && incomplete !== "security" ? nextSteps[incomplete] : null;
  const setupUnlocked = initialConfiguration && !status.locked && status.ownerPasswordConfigured;
  const [error, setError] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    setError(null);
    try { await setupApi.logout(); await onSignedOut(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "HearAlong could not sign out."); }
    finally { setSigningOut(false); }
  }

  return <>
    <header className="settings-header">
      <div>{hasNavigation ? <h2>Settings</h2> : <h1>Settings</h1>}</div>
      <div className="settings-header-actions">
        {!status.locked && !hasNavigation ? <PendingButton className="setup-text-button" pending={signingOut}
          pendingLabel="Signing out…" onClick={() => void signOut()}>Sign out</PendingButton> : null}
        {initialConfiguration ? <a className="setup-secondary" href="/docs/getting-started.html" target="_blank" rel="noopener noreferrer">
          Setup guide (opens in a new tab)</a>
          : <button className="setup-secondary" type="button" onClick={onClose}>Close settings</button>}
        {setupUnlocked && !incomplete
          ? <SaveInitialConfiguration status={status} onSaved={onStatus} /> : null}
      </div>
    </header>
    {setupUnlocked && next ? <div className="setup-next-step">
      <p role="status"><strong>Next:</strong> {next.hint}</p>
      {selectedTab !== next.tab ? <button type="button" className="setup-secondary"
        onClick={() => onTabChange(next.tab)}>Open {next.destination}</button> : null}
    </div> : null}
    <StepError message={error} />
  </>;
}
