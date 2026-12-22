import { useId, useState } from "react";
import { SettingsDialog } from "./SettingsDialog.js";
import { StepError } from "./SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";

export function RemoveConnection({
  name,
  description,
  unavailable,
  busy,
  onRemove,
}: {
  name: string;
  description: string;
  unavailable?: string | undefined;
  busy?: boolean | undefined;
  onRemove: () => Promise<boolean>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hint = useId();
  async function remove() {
    if (removing || busy || unavailable) return;
    setRemoving(true);
    setError(null);
    try {
      if (await onRemove()) setConfirming(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The connection could not be removed.");
    } finally {
      setRemoving(false);
    }
  }
  return (
    <div>
      <button
        className="setup-secondary"
        type="button"
        aria-haspopup="dialog"
        aria-disabled={busy || Boolean(unavailable) || undefined}
        aria-describedby={unavailable ? hint : undefined}
        onClick={event => {
          if (busy || unavailable) return;
          event.currentTarget.focus();
          setError(null);
          setConfirming(true);
        }}
      >
        Remove connection
      </button>
      {unavailable ? (
        <p id={hint} className="field-hint">
          {unavailable}
        </p>
      ) : null}
      {confirming ? (
        <SettingsDialog
          title={`Remove ${name}?`}
          closeLabel="Cancel"
          onClose={() => {
            if (!removing) setConfirming(false);
          }}
        >
          <p>{description}</p>
          <PendingButton
            className="setup-secondary"
            pending={removing}
            blocked={busy === true}
            pendingLabel="Removing connection…"
            onClick={() => void remove()}
          >
            Confirm removal
          </PendingButton>
          <StepError message={error} />
        </SettingsDialog>
      ) : null}
    </div>
  );
}
