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

export function reconcileConnectionStatus(state: ConnectionState, settings: ArrConnectionSettings): ConnectionState {
  const pending = state.pending;
  const currentRevision = settings.pendingRevision;
  const current = currentRevision ? { ...pending, revision: currentRevision, stage: settings.pendingStage } : undefined;
  if (current && current.revision !== pending?.revision) delete current.editor;
  const next = { ...state, settings, pending: current };
  if (!pending) return next;

  const verified = settings.lastResult?.revision === pending.revision ? settings.lastResult : null;
  const discarded = settings.lastDiscarded?.revision === pending.revision ? settings.lastDiscarded : null;
  if (verified) {
    const removed = pending.editor?.removing === true && verified.result === "applied";
    const completion = pending.editor ? { editorId: pending.editor.id, expectedRevision: verified.revision, removed } : undefined;
    return { ...next, ...(completion ? { completion } : {}),
      error: verified.result === "rejected" ? "Arr connection verification failed. The previous connections were kept." : "",
      notice: verified.result !== "applied" ? "" : removed ? "Arr connection removed."
        : completion ? "Arr connections verified and saved." : "Arr connections were updated in another session.",
    };
  }
  if (discarded) return { ...next, error: "",
    notice: discarded.result === "expired" ? "Unclaimed edit expired. Submitted keys were discarded." : "Unclaimed edit cancelled.",
  };
  if (current) return next;
  // Claim and result files are published separately. Do not declare completion during the brief gap.
  if (state.settings?.lastResult?.revision === settings.lastResult?.revision) return { ...next, pending: { ...pending, stage: undefined } };
  return { ...next, notice: "The controller no longer reports this edit. Review the saved connections before trying again." };
}
