import { useState } from "react";
import { SettingsDialog } from "./SettingsDialog.js";

export type ResetDraft = { section: string; restore: () => void };

export function ResetChanges({ draft, disabled = false }: { draft: ResetDraft; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [revision, setRevision] = useState(0);
  return (
    <>
      <button
        type="button"
        className="setup-secondary"
        aria-label={`Reset changes to ${draft.section}`}
        aria-haspopup="dialog"
        aria-disabled={disabled || undefined}
        onClick={event => {
          if (disabled) return;
          event.currentTarget.focus();
          setOpen(true);
        }}
      >
        Reset changes
      </button>
      {open ? (
        <SettingsDialog title={`Reset changes to ${draft.section}?`} onClose={() => setOpen(false)} closeLabel="Cancel">
          <p>
            Discard unsaved edits and restore the last saved values, or the starting values if nothing has been saved.
            This does not change any saved settings.
          </p>
          <button
            type="button"
            className="setup-primary"
            onClick={() => {
              draft.restore();
              setOpen(false);
              setRevision(value => value + 1);
            }}
          >
            Reset changes
          </button>
        </SettingsDialog>
      ) : null}
      <span className="sr-only" role="status">
        {revision ? <span key={revision}>Unsaved changes reset.</span> : null}
      </span>
    </>
  );
}
