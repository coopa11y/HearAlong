import { useLayoutEffect, useRef } from "react";
import { actions, counted } from "../messages.js";
import { BrowseShareLink } from "./BrowseShareLink.js";
import { PendingButton } from "../components/PendingButton.js";
import { useLibraryRefresh } from "./useLibraryRefresh.js";
import type { BrowseShareFilters } from "./browseUrl.js";

export function BrowseLibrarySummary({
  total,
  scanning,
  showResults,
  error,
  canRefresh,
  share,
  reloadResults,
  stale,
  verifiedAt,
}: {
  total: number;
  scanning: boolean;
  stale?: boolean | undefined;
  verifiedAt?: string | null | undefined;
  showResults: boolean;
  error: string | null;
  canRefresh: boolean;
  share: BrowseShareFilters;
  reloadResults: () => void;
}) {
  const refresh = useLibraryRefresh();
  const busy = refresh.phase !== "idle" || scanning;
  const actionsRef = useRef<HTMLElement>(null);
  const refreshFocused = useRef(false);
  const showWarning = stale && showResults;
  useLayoutEffect(() => {
    if (!showWarning && refreshFocused.current && document.activeElement === document.body) actionsRef.current?.focus();
    refreshFocused.current = false;
  }, [showWarning]);
  async function refreshLibrary() {
    if (busy) return;
    if (await refresh.start()) reloadResults();
  }
  return (
    <>
      <div className="library-summary">
        <span id="library-results-count">
          {showResults ? (
            <>
              <strong>{counted(total, "title")}</strong>
              {scanning || refresh.phase === "running" ? " · Scanning" : ""}
            </>
          ) : error ? (
            "Results unavailable"
          ) : (
            "Searching…"
          )}
        </span>
        {canRefresh ? (
          <details className="library-actions">
            <summary ref={actionsRef}>Library actions</summary>
            {!showWarning ? (
              <PendingButton
                className="refresh-library"
                pending={refresh.phase !== "idle"}
                blocked={scanning}
                pendingLabel={actions.refreshing}
                onClick={() => void refreshLibrary()}
              >
                {actions.refresh}
              </PendingButton>
            ) : null}
            <BrowseShareLink filters={share} />
          </details>
        ) : null}
      </div>
      {showWarning ? (
        <div className="notice">
          <p>
            Companion availability needs checking.{" "}
            {verifiedAt ? (
              <>
                Last verified <time dateTime={verifiedAt}>{new Date(verifiedAt).toLocaleString()}</time>.
              </>
            ) : (
              "No completed check yet."
            )}
          </p>
          {canRefresh ? (
            <PendingButton
              className="refresh-library"
              pending={busy}
              pendingLabel={actions.refreshing}
              onFocus={() => {
                refreshFocused.current = true;
              }}
              onBlur={event => {
                if (event.relatedTarget) refreshFocused.current = false;
              }}
              onClick={() => void refreshLibrary()}
            >
              Refresh now
            </PendingButton>
          ) : !scanning ? (
            <p>Ask an administrator to refresh this library.</p>
          ) : null}
        </div>
      ) : null}
      <div role="status" aria-atomic="true">
        {refresh.message ? <p className="field-hint">{refresh.message}</p> : null}
      </div>
    </>
  );
}
