import type { InventoryMode, InventoryPage } from "@hearalong/shared";
import { CompanionSearchPanel } from "./CompanionSearchPanel.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

export function CompanionInventoryFindings({ page, mode, loading, load, onRefresh }: {
  page: InventoryPage; mode: InventoryMode; loading: "mode" | "page" | "refresh" | undefined;
  load: (mode: InventoryMode, after?: string) => void;
  onRefresh: () => void;
}) {
  return <section aria-label="Companion inventory findings" aria-busy={Boolean(loading)}>
    <label>Show findings
      <select value={mode} onChange={(event) => load(event.currentTarget.value === "ongoing" ? "ongoing" : "backfill")}>
        <option value="backfill">Backfill</option>
        <option value="ongoing">Monitor ongoing</option>
      </select>
    </label>{" "}
    <PendingButton className="setup-secondary" pending={loading === "refresh"} blocked={Boolean(loading)}
      pendingLabel="Refreshing findings…" onClick={onRefresh}>Refresh findings</PendingButton>
    {loading === "mode" ? <p><WorkingLabel>Loading findings…</WorkingLabel></p> : null}
    <section aria-labelledby="companion-search-actions">
      <h3 id="companion-search-actions" tabIndex={-1}>Request a companion search</h3>
      <p>Viewing inventory does not start searches. Request one explicitly for an eligible title.</p>
      <CompanionSearchPanel findings={page.findings} available={page.available} />
    </section>
    <PendingButton className="setup-secondary" pending={loading === "page"} blocked={Boolean(loading) || !page.next}
      pendingLabel="Loading next page…" onClick={() => { if (page.next) load(mode, page.next); }}>Next findings page</PendingButton>
  </section>;
}
