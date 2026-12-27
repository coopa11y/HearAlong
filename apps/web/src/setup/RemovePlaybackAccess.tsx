import { useState } from "react";
import type { ManagedAccount } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";
import { PendingButton } from "../components/PendingButton.js";

export function RemovePlaybackAccess({
  listener,
  providerName,
  onChanged,
}: {
  listener: ManagedAccount;
  providerName: string;
  onChanged: (row: ManagedAccount, message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const granted = Boolean(listener.embyUserId || listener.embyDeviceId);
  const label = `Remove playback access for ${listener.username} on ${providerName}`;
  async function remove() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const row = await setupApi.revokeListenerGrant(listener.id);
      onChanged(row, `Removed ${row.username}’s access to ${providerName}. Other server access is unchanged.`);
    } catch {
      setError("Could not remove access. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsDisclosure title={label} headingLevel={4}>
      {granted ? (
        <div data-settings-draft={busy ? "saving" : undefined}>
          <p>This removes access to {providerName} only. The account and its other server grants stay in place.</p>
          <PendingButton
            className="setup-primary"
            pending={busy}
            pendingLabel="Removing access…"
            onClick={() => void remove()}
          >
            Remove access to this server
          </PendingButton>
          {error ? <p role="alert">{error}</p> : null}
        </div>
      ) : (
        <p>No playback access to remove.</p>
      )}
    </SettingsDisclosure>
  );
}
