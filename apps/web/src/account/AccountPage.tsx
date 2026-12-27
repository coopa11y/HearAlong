import { useState, type ReactNode } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { AccountPassword } from "../setup/AccountPassword.js";
import { ListeningHistory } from "../setup/ListeningHistory.js";
import { PlaybackSettings } from "../setup/PlaybackSettings.js";
import { SecurityStep } from "../setup/SecurityStep.js";
import { SettingsDisclosure } from "../setup/SettingsDisclosure.js";
import { AccountPicture } from "./AccountPicture.js";
import { PendingButton } from "../components/PendingButton.js";

export function AccountPage({
  status,
  onStatus,
  updateAccount,
  onSignOut,
  navigation,
  showSecurity = false,
}: {
  status: SetupStatus;
  onStatus: (status: SetupStatus) => void;
  updateAccount: (change: (current: SetupStatus) => SetupStatus) => void;
  onSignOut: () => Promise<void>;
  navigation: ReactNode;
  showSecurity?: boolean;
}) {
  const [signingOut, setSigningOut] = useState<"other" | "current">();
  const [notice, setNotice] = useState("");
  function changePicture(version?: string) {
    updateAccount(current => {
      if (!current.account) return current;
      const account = { ...current.account };
      if (version) account.avatarVersion = version;
      else delete account.avatarVersion;
      return { ...current, account };
    });
  }
  async function signOut(allOtherDevices: boolean) {
    if (signingOut) return;
    setSigningOut(allOtherDevices ? "other" : "current");
    setNotice("");
    try {
      if (allOtherDevices) {
        await setupApi.signOutOtherDevices();
        setNotice("Other devices signed out. This device is still signed in.");
      } else await onSignOut();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Could not sign out.");
    } finally {
      setSigningOut(undefined);
    }
  }
  return (
    <main className="settings-page">
      {navigation}
      <header className="settings-header">
        <h1 tabIndex={-1} data-product-view-title>
          My account
        </h1>
      </header>
      <section className="settings-panel setup-surface">
        <h2>Playback preferences</h2>
        <PlaybackSettings
          initial={status.draft.playback}
          discoverLanguages={status.account?.role === "admin" || status.account?.canBrowse === true}
          onSaved={playback => updateAccount(current => ({ ...current, draft: { ...current.draft, playback } }))}
        />
        {status.account ? (
          <SettingsDisclosure headingLevel={2} title="Profile picture">
            <AccountPicture version={status.account.avatarVersion} onChange={changePicture} />
          </SettingsDisclosure>
        ) : null}
        <SettingsDisclosure
          headingLevel={2}
          title={status.account?.owner ? "Owner security" : "Change your password"}
          active={showSecurity}
        >
          {status.account?.owner ? (
            <SecurityStep
              locked={false}
              initialOwnerName={status.draft.ownerName}
              ownerPasswordConfigured={status.ownerPasswordConfigured}
              onUnlocked={onStatus}
              onComplete={onStatus}
            />
          ) : (
            <AccountPassword />
          )}
        </SettingsDisclosure>
        <section aria-label="Sessions">
          <h2>Sessions</h2>
          <p>
            {status.account?.rememberedDevice ? "This device is remembered." : "This is a browser-session sign-in."}
          </p>
          <PendingButton
            className="setup-secondary"
            pending={signingOut === "other"}
            blocked={Boolean(signingOut)}
            pendingLabel="Signing out other devices…"
            onClick={() => void signOut(true)}
          >
            Sign out other devices
          </PendingButton>{" "}
          <PendingButton
            className="setup-secondary"
            pending={signingOut === "current"}
            blocked={Boolean(signingOut)}
            pendingLabel="Signing out…"
            onClick={() => void signOut(false)}
          >
            Sign out
          </PendingButton>
          <p role="status">{notice}</p>
        </section>
        <section aria-label="Listening history">
          <h2>Listening history</h2>
          <ListeningHistory />
        </section>
      </section>
    </main>
  );
}
