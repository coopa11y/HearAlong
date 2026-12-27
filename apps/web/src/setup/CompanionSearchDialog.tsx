import { useState } from "react";
import type { InventoryFinding } from "@hearalong/shared";
import { searchApi } from "../api/searchApi.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { PendingButton } from "../components/PendingButton.js";

export function CompanionSearchDialog({
  finding,
  eligible,
  onClose,
  onQueued,
}: {
  finding: InventoryFinding;
  eligible: boolean;
  onClose: () => void;
  onQueued: (identity: string) => void;
}) {
  const { identity, label } = finding;
  const integration = identity.startsWith("tmdb:") ? "Radarr" : "Sonarr";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function confirm() {
    if (busy || !eligible) return;
    setBusy(true);
    setError("");
    try {
      const result = await searchApi.requestCompanionSearch(identity);
      if (!result.queued)
        throw new Error("The controller did not queue this request. Check the latest inventory and try again.");
      onQueued(identity);
    } catch (reason) {
      setError(
        reason instanceof Error && reason.message
          ? reason.message
          : "The request was not confirmed. Check Search requests before trying again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsDialog title="Search for companion audio" onClose={onClose} focusFallback="#companion-search-actions">
      <p>
        Request one search for <strong>{label ?? identity}</strong>
        {label ? ` (${identity})` : ""}. The companion {integration} instance chooses, downloads, and imports a file if
        it finds a match. HearAlong then verifies and prepares the audio. It will not change the primary media or repeat
        the search.
      </p>
      <p>Only request media you have the right to acquire.</p>
      {!eligible && !busy ? (
        <p role="status">
          This search is no longer available. Close this dialog and check the latest inventory and requests.
        </p>
      ) : null}
      <PendingButton
        className="setup-primary"
        data-settings-draft={busy ? "saving" : undefined}
        blocked={!eligible}
        pending={busy}
        pendingLabel="Sending request…"
        onClick={() => void confirm()}
      >
        Confirm one search
      </PendingButton>
      {error ? <p role="alert">{error}</p> : null}
    </SettingsDialog>
  );
}
