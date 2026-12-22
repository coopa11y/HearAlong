import { useEffect, useRef, useState } from "react";
import type { InventoryMode, InventoryOptions, InventoryPage } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { CompanionInventoryFindings, type InventoryAction } from "./CompanionInventoryFindings.js";
import { RetryRead } from "./RetryRead.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { ResetChanges } from "./ResetChanges.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

const initialOptions = { ongoing: false, backfill: false };

export function ArrIntegrationSettings({ view = "settings" }: { view?: "settings" | "activity" }) {
  const [page, setPage] = useState<InventoryPage | null>(null);
  const [options, setOptions] = useState<InventoryOptions>(initialOptions);
  const [savedOptions, setSavedOptions] = useState<InventoryOptions>(initialOptions);
  const [mode, setMode] = useState<InventoryMode>("backfill");
  const [cursors, setCursors] = useState([""]);
  const [loading, setLoading] = useState<InventoryAction>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [findingsOpen, setFindingsOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    let active = true;
    void setupApi.companionInventory().then((result) => {
      if (!active) return;
      setPage(result); setMode(result.mode ?? "backfill");
      setOptions(result.options); setSavedOptions(result.options);
    }).catch(() => { if (active) setError("Could not read inventory. Retry below. If it still fails, check the Arr controller’s policy and inventory storage."); });
    return () => { active = false; };
  }, [attempt]);

  async function load(action: InventoryAction, nextMode = mode) {
    if (loading) return;
    const pages = action === "mode" ? [""] : action === "previous" ? cursors.slice(0, -1)
      : action === "next" && page?.next ? [...cursors, page.next] : cursors;
    const id = ++requestId.current;
    setLoading(action);
    setError(""); setNotice(action === "refresh" ? "Refreshing inventory findings…" : "Loading inventory findings…");
    try {
      const result = await setupApi.companionInventory(nextMode, pages.at(-1));
      if (id !== requestId.current) return;
      if (!result.configured || (!result.available && page?.available)) {
        setNotice("");
        setError("The controller’s inventory is unavailable. These are the last results. Check the Arr controller and refresh findings before searching.");
        return;
      }
      setPage(result); setMode(nextMode); setCursors(pages);
      const count = result.findings.length;
      const shows = `Showing ${count} ${count === 1 ? "finding" : "findings"}.`;
      setNotice(result.available ? `${action === "refresh" ? "Inventory findings refreshed. " : ""}Page ${pages.length}. ${shows}`
        : "The controller has not reported inventory yet. Refresh findings after the next scan.");
    } catch {
      if (id === requestId.current) {
        setNotice("");
        setError(`Could not load ${nextMode === "ongoing" ? "Monitor ongoing" : "Backfill"} page ${pages.length}. Your current page is unchanged. Check the Arr controller and refresh findings.`);
      }
    } finally {
      if (id === requestId.current) setLoading(undefined);
    }
  }

  async function save() {
    if (saving) return;
    setSaving(true); setError(""); setNotice("");
    try {
      const saved = await setupApi.saveCompanionInventory(options);
      setOptions(saved); setSavedOptions(saved);
      setNotice("Inventory options saved. No searches were started.");
    } catch { setError("Inventory options were not saved. Your edits are still here. Check that HearAlong can write to the shared inventory policy folder, then save again."); }
    finally { setSaving(false); }
  }

  const saved = [savedOptions.ongoing && "Monitor ongoing", savedOptions.backfill && "Backfill"].filter(Boolean);
  return <section aria-label="Media automation availability"
    data-settings-summary={page?.configured ? saved.join(" · ") || "Off" : undefined}>
    {view === "settings" ? <p>Companion inventory is off by default. It does not start searches.</p> : null}
    {!findingsOpen ? <p role="status">{notice}</p> : null}
    {error && !findingsOpen ? <p role="alert">{error}</p> : null}
    <RetryRead subject="inventory" failed={!page && Boolean(error)} loaded={Boolean(page)} destination="[data-inventory-start]"
      retry={() => { setError(""); setAttempt(n => n + 1); }} />
    {!page && !error ? <p><WorkingLabel>Loading inventory options…</WorkingLabel></p> : null}
    {page?.configured === false ? <p data-inventory-start tabIndex={-1}>Connect the Arr controller policy and state mounts to manage inventory here.</p> : null}
    {page?.configured ? <>
      {view === "settings" ? <form onChange={() => { setNotice(""); setError(""); }}
        data-settings-draft={saving ? "saving" : options !== savedOptions ? "dirty" : undefined}
        onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <fieldset>
          <legend>Read-only inventory options</legend>
          <label><input data-inventory-start type="checkbox" checked={options.ongoing} disabled={saving} aria-describedby="inventory-ongoing-description"
            onChange={(event) => { const ongoing = event.currentTarget.checked; setOptions((current) => ({ ...current, ongoing })); }} /> Monitor ongoing</label>
          <p id="inventory-ongoing-description">Report missing companions for newly imported, monitored media.</p>
          <label><input type="checkbox" checked={options.backfill} disabled={saving} aria-describedby="inventory-backfill-description"
            onChange={(event) => { const backfill = event.currentTarget.checked; setOptions((current) => ({ ...current, backfill })); }} /> Backfill</label>
          <p id="inventory-backfill-description">Check your existing monitored library. No title list is required.</p>
        </fieldset>
        <div className="setup-actions">
          <PendingButton type="submit" className="setup-secondary" pending={saving} pendingLabel="Saving inventory options…">Save inventory options</PendingButton>
          <ResetChanges disabled={saving} draft={{ section: "inventory options", restore: () => {
            setOptions(savedOptions); setNotice(""); setError("");
          } }} />
        </div>
      </form> : <>
      <p>{page.available ? "The controller has reported inventory findings." : "Waiting for the controller to report inventory."}</p>
      <button data-inventory-start type="button" className="setup-secondary" onClick={(event) => { event.currentTarget.focus(); setFindingsOpen(true); }}>
        View inventory findings
      </button>
      {findingsOpen ? <SettingsDialog title="Inventory findings" closeLabel="Close" onClose={() => {
        requestId.current++; setLoading(undefined); setNotice(""); setFindingsOpen(false);
      }}>
        <p role="status" aria-atomic="true">{notice}</p>
        {error ? <p role="alert">{error}</p> : null}
        <CompanionInventoryFindings page={page} mode={mode} loading={loading} pageNumber={cursors.length}
          stale={Boolean(error)} load={(action, next) => void load(action, next)} />
      </SettingsDialog> : null}
      </>}
    </> : null}
  </section>;
}
