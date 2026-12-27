import type { InventoryMode, InventoryPage, InventoryScan } from "@hearalong/shared";
import { CompanionSearchPanel } from "./CompanionSearchPanel.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

export type InventoryAction = "mode" | "previous" | "next" | "refresh";

const scanStates: Record<InventoryScan["state"], string> = {
  scanning: "Scan in progress. Refresh findings for updates.",
  complete: "Scan complete.",
  changed: "The catalog changed. Results are partial until the next pass.",
  "invalid-path": "Partial scan. Correct the affected title folders in Arr before the next pass.",
  "rate-limited": "Arr limited requests. The controller waits at least a minute before retrying.",
  unknown: "Partial scan. Arr did not confirm every file status. The controller will retry in a minute.",
  unavailable: "Scan paused. Verify both connections, catalog IDs and library roots. The controller will retry.",
};

export function CompanionInventoryFindings({
  page,
  mode,
  loading,
  load,
  pageNumber,
  stale,
}: {
  page: InventoryPage;
  mode: InventoryMode;
  loading: InventoryAction | undefined;
  pageNumber: number;
  stale: boolean;
  load: (action: InventoryAction, mode?: InventoryMode) => void;
}) {
  return (
    <section aria-label="Companion inventory findings" aria-busy={Boolean(loading)}>
      <div className="inventory-toolbar">
        <label className="setup-field">
          <span>Show findings</span>
          <select
            value={mode}
            aria-disabled={Boolean(loading)}
            onChange={event => load("mode", event.currentTarget.value === "ongoing" ? "ongoing" : "backfill")}
          >
            <option value="backfill">Backfill</option>
            <option value="ongoing">Monitor ongoing</option>
          </select>
        </label>
        <PendingButton
          className="setup-secondary"
          pending={loading === "refresh"}
          blocked={Boolean(loading)}
          pendingLabel="Refreshing findings…"
          onClick={() => load("refresh")}
        >
          Refresh findings
        </PendingButton>
      </div>
      {loading === "mode" ? (
        <p>
          <WorkingLabel>Loading findings…</WorkingLabel>
        </p>
      ) : null}
      {page.scans?.length ? (
        <ul aria-label="Inventory scans">
          {page.scans.map(scan => (
            <li key={scan.kind}>
              <strong>{scan.kind === "movie" ? "Radarr" : "Sonarr"}</strong>: {scan.checked} of {scan.total} titles
              checked. {scanStates[scan.state]}
              {scan.held
                ? ` Held for invalid paths: ${scan.held}. Check ${scan.example} against the configured library roots.`
                : ""}{" "}
              Last complete scan: {scan.lastGood ? new Date(scan.lastGood * 1000).toLocaleString() : "none yet"}.
            </li>
          ))}
        </ul>
      ) : null}
      {!page.options[mode] ? (
        <p>
          This view is off. Enable {mode === "ongoing" ? "Monitor ongoing" : "Backfill"} in the Arr plugin’s inventory
          options to collect new findings.
        </p>
      ) : null}
      <div className="issue-pager" role="group" aria-label="Inventory pages">
        <PendingButton
          className="setup-secondary"
          pending={loading === "previous"}
          blocked={Boolean(loading) || pageNumber === 1}
          pendingLabel="Loading previous page…"
          onClick={() => load("previous")}
        >
          Previous findings page
        </PendingButton>
        <span>Page {pageNumber}</span>
        <PendingButton
          className="setup-secondary"
          pending={loading === "next"}
          blocked={Boolean(loading) || !page.next}
          pendingLabel="Loading next page…"
          onClick={() => load("next")}
        >
          Next findings page
        </PendingButton>
      </div>
      <section aria-labelledby="companion-search-actions">
        <h3 id="companion-search-actions" tabIndex={-1}>
          Request a companion search
        </h3>
        <p>Viewing inventory does not start searches. Request one explicitly for an eligible title.</p>
        <CompanionSearchPanel findings={page.findings} available={page.available} blocked={stale || Boolean(loading)} />
      </section>
    </section>
  );
}
