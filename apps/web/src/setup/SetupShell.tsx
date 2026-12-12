import { ResetChanges, type ResetDraft } from "./ResetChanges.js";
import { PendingButton } from "../components/PendingButton.js";

export function SetupActions({ primaryLabel = "Save changes", busy = false, working = busy, pendingLabel = "Saving changes…",
  saved = false, blocked = false, savedMessage = "Changes saved.", reset }: {
  primaryLabel?: string;
  busy?: boolean;
  working?: boolean;
  pendingLabel?: string;
  saved?: boolean;
  blocked?: boolean;
  savedMessage?: string;
  reset?: ResetDraft;
}) {
  return (
    <>
      <div className="setup-actions">
        <PendingButton className="setup-primary" type="submit" pending={working} pendingLabel={pendingLabel}
          blocked={busy || blocked}>{primaryLabel}</PendingButton>
        {reset ? <ResetChanges draft={reset} disabled={busy} /> : null}
      </div>
      <p role="status" className="setup-success">{saved ? savedMessage : ""}</p>
    </>
  );
}

export function StepError({ message }: { message: string | null }) {
  return message ? <div className="setup-error" role="alert">{message}</div> : null;
}
