import { useContext } from "react";
import { SettingsFormContext } from "./SettingsFormContext.js";
import { ResetChanges, type ResetDraft } from "./ResetChanges.js";
import { PendingButton } from "../components/PendingButton.js";

export function SetupActions({
  primaryLabel = "Save changes",
  busy = false,
  working = busy,
  pendingLabel = "Saving changes…",
  updatesWorker = false,
  saved = false,
  newerDraft = false,
  blocked = false,
  savedMessage = "Changes saved.",
  reset,
}: {
  primaryLabel?: string;
  busy?: boolean;
  working?: boolean;
  pendingLabel?: string;
  updatesWorker?: boolean;
  saved?: boolean;
  newerDraft?: boolean;
  blocked?: boolean;
  savedMessage?: string;
  reset?: ResetDraft;
}) {
  const pending = useContext(SettingsFormContext)?.workerPending && updatesWorker;
  const acknowledgement = pending
    ? "Saved locally. Worker update pending; HearAlong retries automatically."
    : savedMessage;
  return (
    <>
      <div className="setup-actions">
        <PendingButton
          className="setup-primary"
          type="submit"
          pending={working}
          pendingLabel={pendingLabel}
          blocked={busy || blocked}
        >
          {primaryLabel}
        </PendingButton>
        {reset ? <ResetChanges draft={reset} disabled={busy} /> : null}
      </div>
      <p role="status" className="setup-success">
        {newerDraft ? "Newer edits are not saved." : saved ? acknowledgement : ""}
      </p>
    </>
  );
}

export function StepError({ message }: { message: string | null }) {
  return message ? (
    <div className="setup-error" role="alert">
      {message}
    </div>
  ) : null;
}
