import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ListeningHistoryEntry } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { RetryRead } from "./RetryRead.js";
import { StepError } from "./SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";

export function ListeningHistory() {
  const [entries, setEntries] = useState<ListeningHistoryEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestPending = useRef(false);
  const clearRef = useRef<HTMLButtonElement>(null);
  const openConfirmRef = useRef<HTMLButtonElement>(null);
  const restoreConfirmFocus = useRef(false);
  const cleared = useRef(false);
  const emptyRef = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    if (cleared.current && entries?.length === 0) {
      cleared.current = false;
      emptyRef.current?.focus();
    }
  }, [entries]);
  useLayoutEffect(() => {
    if (confirm) clearRef.current?.focus();
    else if (restoreConfirmFocus.current) {
      restoreConfirmFocus.current = false;
      openConfirmRef.current?.focus();
    }
  }, [confirm]);
  useEffect(() => {
    let active = true;
    void setupApi
      .listeningHistory()
      .then(value => {
        if (active) setEntries(value);
      })
      .catch(() => {
        if (active) setError("HearAlong could not load your listening history.");
      });
    return () => {
      active = false;
    };
  }, [attempt]);
  async function clear() {
    if (requestPending.current) return;
    requestPending.current = true;
    setBusy(true);
    setError(null);
    try {
      await setupApi.clearListeningHistory();
      cleared.current = document.activeElement === clearRef.current;
      setEntries([]);
      setConfirm(false);
    } catch {
      setError("HearAlong could not clear your listening history.");
    } finally {
      requestPending.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <p>Only companion audio you join is recorded here. This list is private to your HearAlong account.</p>
      <RetryRead
        subject="listening history"
        failed={Boolean(error && !entries)}
        loaded={Boolean(entries)}
        destination="[data-history-start]"
        retry={() => {
          setError(null);
          setAttempt(n => n + 1);
        }}
      />
      {entries?.length ? (
        <>
          {confirm ? (
            <section aria-label="Confirm clear listening history">
              <p>
                Remove all listening history for your HearAlong account? This does not affect other accounts or your
                media server’s history.
              </p>
              <PendingButton
                ref={clearRef}
                className="setup-secondary"
                pending={busy}
                pendingLabel="Clearing history…"
                onClick={() => void clear()}
              >
                Clear all entries
              </PendingButton>{" "}
              <button
                className="setup-secondary"
                type="button"
                disabled={busy}
                onClick={() => {
                  restoreConfirmFocus.current = true;
                  setError(null);
                  setConfirm(false);
                }}
              >
                Cancel
              </button>
              <span className="sr-only" role="status">
                {busy ? "Clearing history…" : ""}
              </span>
              <StepError message={error} />
            </section>
          ) : (
            <button
              data-history-start
              ref={openConfirmRef}
              className="setup-secondary"
              type="button"
              onClick={() => setConfirm(true)}
            >
              Clear listening history
            </button>
          )}
          <ol>
            {entries.map(entry => (
              <li key={entry.itemId}>
                <strong>{entry.title}</strong>
                {entry.subtitle ? ` · ${entry.subtitle}` : ""} —{" "}
                <time dateTime={entry.listenedAt}>{new Date(entry.listenedAt).toLocaleString()}</time>
              </li>
            ))}
          </ol>
        </>
      ) : error ? (
        <StepError message={error} />
      ) : (
        <p data-history-start ref={emptyRef} tabIndex={-1} role="status">
          {entries ? "No listening history yet." : "Loading listening history…"}
        </p>
      )}
    </>
  );
}
