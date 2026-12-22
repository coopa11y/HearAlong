import type { ArrConnectionSettings } from "@hearalong/shared";

export interface PendingEdit {
  revision: string;
  stage: ArrConnectionSettings["pendingStage"];
  editor?: { id: number; removing: boolean };
}

export interface ConnectionState {
  settings?: ArrConnectionSettings | null;
  pending?: PendingEdit | undefined;
  completion?: { editorId: number; expectedRevision: string; removed: boolean };
  notice: string;
  error: string;
}

export const initialConnectionState: ConnectionState = { notice: "", error: "" };

function verifiedEdit(
  next: ConnectionState,
  pending: PendingEdit,
  verified: NonNullable<ArrConnectionSettings["lastResult"]>,
): ConnectionState {
  const removed = pending.editor?.removing === true && verified.result === "applied";
  const completion = pending.editor
    ? { editorId: pending.editor.id, expectedRevision: verified.revision, removed }
    : undefined;
  const name = verified.inventoryConflict === "radarr" ? "Radarr" : "Sonarr";
  const rejected = verified.inventoryConflict
    ? `The verified ${name} connections don’t match the saved inventory. Nothing was changed. Check both connections, then restore the original pair or choose a fresh inventory and save again.`
    : "Arr connection verification failed. The previous connections were kept.";
  return {
    ...next,
    ...(completion ? { completion } : {}),
    error: verified.result === "rejected" ? rejected : "",
    notice:
      verified.result !== "applied"
        ? ""
        : removed
          ? "Arr connection removed."
          : completion
            ? "Arr connections verified and saved."
            : "Arr connections were updated in another session.",
  };
}

export function reconcileConnectionStatus(state: ConnectionState, settings: ArrConnectionSettings): ConnectionState {
  const pending = state.pending;
  const currentRevision = settings.pendingRevision;
  const current = currentRevision ? { ...pending, revision: currentRevision, stage: settings.pendingStage } : undefined;
  if (current && current.revision !== pending?.revision) delete current.editor;
  const next = { ...state, settings, pending: current };
  if (!pending) return next;

  const verified = settings.lastResult?.revision === pending.revision ? settings.lastResult : null;
  const discarded = settings.lastDiscarded?.revision === pending.revision ? settings.lastDiscarded : null;
  if (verified) return verifiedEdit(next, pending, verified);
  if (discarded)
    return {
      ...next,
      error: "",
      notice:
        discarded.result === "expired"
          ? "Unclaimed edit expired. Submitted keys were discarded."
          : "Unclaimed edit cancelled.",
    };
  if (current) return next;
  // Claim and result files are published separately. Do not declare completion during the brief gap.
  if (state.settings?.lastResult?.revision === settings.lastResult?.revision)
    return { ...next, pending: { ...pending, stage: undefined } };
  return {
    ...next,
    notice: "The controller no longer reports this edit. Review the saved connections before trying again.",
  };
}
