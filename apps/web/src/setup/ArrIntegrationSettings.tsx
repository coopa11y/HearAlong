import { useEffect, useRef, useState } from "react";
import type { InventoryMode, InventoryOptions, InventoryPage } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { CompanionInventoryFindings } from "./CompanionInventoryFindings.js";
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
  const [loading, setLoading] = useState<"mode" | "page" | "refresh">();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [findingsOpen, setFindingsOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    let active = true;
    void setupApi.companionInventory("backfill").then((result) => {
      if (active) { setPage(result); setOptions(result.options); setSavedOptions(result.options); }
    }).catch(() => { if (active) setError("Could not load companion inventory."); });
    return () => { active = false; };
  }, [attempt]);

  async function load(nextMode: InventoryMode, after = "", refresh = false) {
    const id = ++requestId.current;
    setLoading(refresh ? "refresh" : after ? "page" : "mode");
    setError(""); setNotice(refresh ? "Refreshing inventory findings…" : "");
    try {
      const result = await setupApi.companionInventory(nextMode, after);
      if (id !== requestId.current) return;
      setPage(result); setMode(nextMode);
      const count = result.findings.length;
      const shows = `Showing ${count} ${count === 1 ? "finding" : "findings"}.`;
      setNotice(refresh ? (result.available ? `Inventory findings refreshed. ${shows}` : "Inventory refreshed. The controller has not reported findings yet.") : shows);
    } catch {
      if (id === requestId.current) {
        setNotice("");
        setError(refresh ? "Could not refresh inventory findings. Try again." : "Could not load companion inventory.");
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
    } catch { setError("Could not save inventory options."); }
    finally { setSaving(false); }
  }

  return <section aria-label="Media automation availability">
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
      {findingsOpen ? <SettingsDialog title="Inventory findings" onClose={() => setFindingsOpen(false)}>
        <p role="status" aria-atomic="true">{notice}</p>
        {error ? <p role="alert">{error}</p> : null}
        <CompanionInventoryFindings page={page} mode={mode} loading={loading}
          load={(next, after) => void load(next, after)} onRefresh={() => void load(mode, "", true)} />
      </SettingsDialog> : null}
      </>}
    </> : null}
  </section>;
}
