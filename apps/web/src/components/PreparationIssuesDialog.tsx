import { useState, type RefObject } from "react";
import type { AudioPreparationIssue, AudioPreparationStatus } from "@hearalong/shared";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { PendingButton } from "./PendingButton.js";
import { IssuePages } from "./IssuePages.js";
import { setupApi } from "../api/setupApi.js";

type RetryFeedback = { title: string } & ({ state: "submitting" | "queued" } | { state: "failed"; message: string });

function describeRetry(status: AudioPreparationStatus, id: string, action: RetryFeedback): string {
  const { title } = action;
  if (action.state === "submitting") return `Queuing retry for ${title}…`;
  if (action.state === "failed") return `Could not queue retry for ${title}: ${action.message}`;
  const result = status.retryOutcomes?.[id];
  if (result === "verified") return `Verified companion audio for ${title}.`;
  if (result === "needs-review") return `The retry for ${title} still needs preparation review.`;
  if (result === "source-unavailable") return `The worker could not find the media pair for ${title}.`;
  if (!status.available || result === "unavailable") return `Waiting for worker status for ${title}.`;
  return `Retry queued for ${title}. No replacement search was requested.`;
}

export function PreparationIssuesDialog({
  status,
  onRetry,
  onClose,
  onOpenSettings,
  returnFocusRef,
}: {
  status: AudioPreparationStatus;
  onRetry: (id: string) => Promise<void>;
  onClose: () => void;
  onOpenSettings?: () => void;
  returnFocusRef: RefObject<HTMLElement | null>;
}) {
  const [actions, setActions] = useState<Record<string, RetryFeedback>>({});
  const [lastId, setLastId] = useState("");
  const groups = (issues: AudioPreparationIssue[]) => [
    { label: "Errors", issues: issues.filter(issue => issue.error) },
    { label: "Needs review", issues: issues.filter(issue => !issue.error) },
  ];

  async function retry(issue: AudioPreparationIssue) {
    const { id, title } = issue;
    setLastId(id);
    setActions(current => ({ ...current, [id]: { title, state: "submitting" } }));
    try {
      await onRetry(id);
      setActions(current => ({ ...current, [id]: { title, state: "queued" } }));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "HearAlong could not queue a preparation retry.";
      setActions(current => ({ ...current, [id]: { title, state: "failed", message } }));
    }
  }
  const latest = actions[lastId];

  return (
    <SettingsDialog
      className="preparation-review"
      title="Companion preparation"
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      focusFallback="[data-product-view-title], #product-open-settings"
    >
      {status.available || !latest ? <p>{status.message}</p> : null}
      <p className="preparation-action-status" role="status" aria-atomic="true">
        {latest ? describeRetry(status, lastId, latest) : ""}
      </p>
      <IssuePages
        name="preparation issues"
        total={status.reviewRequired}
        initial={status.issues ?? []}
        revision={status.issueRevision}
        refreshKey={status.queueRevision}
        load={async offset => {
          const next = await setupApi.audioPreparationStatus(offset);
          if (!next.available || next.issueRevision !== status.issueRevision) {
            throw new Error("Preparation status changed or is unavailable. Wait for the next refresh and try again.");
          }
          return next.issues;
        }}
      >
        {issues =>
          groups(issues).map(group =>
            group.issues.length ? (
              <section key={group.label} aria-label={group.label}>
                <h3>
                  {group.label} ({group.issues.length})
                </h3>
                <ul className="preparation-issue-list">
                  {group.issues.map(issue => {
                    const outcome = status.retryOutcomes?.[issue.id];
                    const action = actions[issue.id];
                    const submitting = action?.state === "submitting";
                    const queued = issue.actionPending || outcome === "queued" || outcome === "unavailable";
                    const unavailable = !status.available && !queued && !submitting;
                    return (
                      <li key={issue.id}>
                        <div>
                          <strong>{issue.title}</strong>
                          <p>{issue.reason}</p>
                          {action && issue.id !== lastId ? <p>{describeRetry(status, issue.id, action)}</p> : null}
                          {issue.attempts ? <small>Preparation attempts: {issue.attempts}</small> : null}
                          {issue.lastAttempt ? (
                            <small>
                              Last attempt:{" "}
                              <time dateTime={issue.lastAttempt}>{new Date(issue.lastAttempt).toLocaleString()}</time>
                            </small>
                          ) : null}
                        </div>
                        {issue.retryable !== false ? (
                          <PendingButton
                            pending={submitting}
                            blocked={queued || unavailable}
                            pendingLabel="Queuing retry…"
                            aria-label={`${queued ? "Preparation retry pending" : unavailable ? "Worker unavailable" : "Retry preparation"}: ${issue.title}`}
                            onClick={() => void retry(issue)}
                          >
                            {queued ? "Retry pending" : unavailable ? "Worker unavailable" : "Retry preparation"}
                          </PendingButton>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              </section>
            ) : null,
          )
        }
      </IssuePages>
      {status.available && !status.reviewRequired ? <p>No issues are currently reported.</p> : null}
      {onOpenSettings ? (
        <button className="text-button" type="button" onClick={onOpenSettings}>
          Companion audio settings
        </button>
      ) : null}
    </SettingsDialog>
  );
}
