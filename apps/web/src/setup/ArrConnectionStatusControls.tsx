import type { RefObject } from "react";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

export function ArrConnectionStatusControls({
  notice,
  error,
  pending,
  stage,
  busy,
  refreshing,
  feedback,
  refreshButton,
  onRefresh,
  onCancel,
}: {
  notice: string;
  error: string;
  pending: boolean;
  stage: "staged" | "claimed" | undefined;
  busy: boolean;
  refreshing: boolean;
  feedback: string;
  refreshButton: RefObject<HTMLButtonElement | null>;
  onRefresh: () => void;
  onCancel: () => void;
}) {
  const message =
    stage === "claimed"
      ? "Controller is verifying the edit. It can no longer be cancelled."
      : stage === "staged"
        ? "Edit staged. Waiting for the controller to claim it."
        : "Arr connection verification is pending.";
  return (
    <>
      <p role="status">{notice}</p>
      {error ? <p role="alert">{error}</p> : null}
      {pending ? <p role="status">{stage === "claimed" ? <WorkingLabel>{message}</WorkingLabel> : message}</p> : null}
      <div className="connection-actions">
        <PendingButton
          ref={refreshButton}
          className="setup-secondary"
          pending={refreshing}
          pendingLabel="Refreshing status…"
          blocked={busy}
          onClick={onRefresh}
        >
          Refresh connection status
        </PendingButton>
        {pending && stage === "staged" ? (
          <button
            type="button"
            className="setup-secondary"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onCancel();
            }}
          >
            Cancel unclaimed edit
          </button>
        ) : null}
      </div>
      <p role="status" aria-atomic="true">
        {feedback}
      </p>
    </>
  );
}
