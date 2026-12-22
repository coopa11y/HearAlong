import { useState } from "react";
import { setupSteps, type SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { StepError } from "./SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";

export function SaveInitialConfiguration({
  status,
  onSaved,
}: {
  status: SetupStatus;
  onSaved: (status: SetupStatus) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = setupSteps.every(item => item === "review" || status.completedSteps.includes(item));
  async function save() {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await setupApi.finish());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not save the configuration.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PendingButton
        className="setup-primary"
        pending={busy}
        blocked={!ready}
        pendingLabel="Saving configuration…"
        onClick={() => void save()}
      >
        Save configuration
      </PendingButton>
      <StepError message={error} />
    </>
  );
}
