import { BrowseShareLink } from "./BrowseShareLink.js";
import { PendingButton } from "../components/PendingButton.js";
import { useLibraryRefresh } from "./useLibraryRefresh.js";
import type { BrowseShareFilters } from "./browseUrl.js";

export function BrowseLibrarySummary({ total, scanning, showResults, error, canRefresh, share, reloadResults }: {
  total: number;
  scanning: boolean;
  showResults: boolean;
  error: string | null;
  canRefresh: boolean;
  share: BrowseShareFilters;
  reloadResults: () => void;
}) {
  const refresh = useLibraryRefresh();
  const busy = refresh.phase !== "idle" || scanning;
  async function refreshLibrary() {
    if (busy) return;
    if (await refresh.start()) reloadResults();
  }
  return <>
    <div className="library-summary">
      <span>{showResults ? <><strong>{total}</strong> {total === 1 ? "title" : "titles"}{scanning || refresh.phase === "running" ? " · Scanning" : ""}</>
        : error ? "Results unavailable" : "Searching…"}</span>
      {canRefresh ? <details className="library-actions"><summary>Library actions</summary>
        <PendingButton className="refresh-library" pending={refresh.phase !== "idle"} blocked={scanning}
          pendingLabel="Refreshing library…"
          onClick={() => void refreshLibrary()}>Refresh library</PendingButton>
        <BrowseShareLink filters={share} />
      </details> : null}
    </div>
    <div role="status" aria-atomic="true">{refresh.message ? <p className="field-hint">{refresh.message}</p> : null}</div>
  </>;
}
