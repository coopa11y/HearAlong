import { useEffect, useRef, useState } from "react";
import type { CompanionSyncChoice, CompanionSyncPage, CompanionSyncProvider, CompanionSyncUpdate } from "@hearalong/shared";
import { setupApi, SetupRequestError } from "../api/setupApi.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";
import { arrIntegrations } from "./arrConnectionLabels.js";
import { CompanionSyncPairFields } from "./CompanionSyncPairFields.js";
import { needsSyncProfile, sameChoice, syncSummary } from "./companionSyncChoices.js";
import { ResetChanges } from "./ResetChanges.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { StepError } from "./SetupShell.js";

const safety = "HearAlong never starts a search or deletes media during sync. Radarr and Sonarr can still download monitored titles through RSS.";

function SyncAvailability({ page, connected }: { page: CompanionSyncPage | undefined; connected: boolean }) {
  if (!connected) return <p>While Arr Automation is inactive, you can turn off saved sync options but cannot enable new ones.</p>;
  if (!page || page.enabled) return null;
  return <p>Sync is unavailable. Check the Arr controller and refresh.
    If needed, set <code>HEARALONG_COMPANION_SYNC=1</code> for the app and controller, then recreate both services.</p>;
}

function syncDraft(page?: CompanionSyncPage, draft?: CompanionSyncUpdate) {
  const options = draft?.options ?? page?.options ?? {};
  const changes = arrIntegrations.filter(({ kind }) => !sameChoice(options[kind], page?.options[kind]));
  const conflict = draft && draft.expectedRevision !== page?.revision;
  const invalid = page && changes.filter(({ kind }) => needsSyncProfile(page, kind, options[kind]));
  return { options, changes, conflict, invalid: invalid ?? [] };
}

export function CompanionSyncSettings({ connected = true }: { connected?: boolean }) {
  const [page, setPage] = useState<CompanionSyncPage>();
  const [draft, setDraft] = useState<CompanionSyncUpdate>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<"refresh" | "save" | "load" | undefined>("load");
  const [notice, setNotice] = useState<"refreshed" | "saved">();
  const [error, setError] = useState<string | null>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    void setupApi.companionSync(abort.signal).then(result => {
      if (!abort.signal.aborted) setPage(result);
    }, () => {
      if (!abort.signal.aborted) setError("Could not load catalog sync. Refresh sync status to try again.");
    }).finally(() => { if (!abort.signal.aborted) setBusy(undefined); });
    return () => abort.abort();
  }, []);

  const { options, changes, conflict, invalid } = syncDraft(page, draft);
  const saving = busy === "save";
  const blocked = !draft || Boolean(busy || conflict || invalid.length);

  function edit(kind: CompanionSyncProvider, choice: CompanionSyncChoice | undefined) {
    if (!page || busy) return;
    const next = { ...options };
    if (choice) next[kind] = choice;
    else delete next[kind];
    const unchanged = arrIntegrations.every(item => sameChoice(next[item.kind], page.options[item.kind]));
    setDraft(unchanged ? undefined : { options: next, expectedRevision: draft ? draft.expectedRevision : page.revision });
    setError(null); setNotice(undefined);
  }

  async function refresh() {
    if (busy) return;
    setBusy("refresh"); setNotice(undefined); setError(null);
    try {
      const result = await setupApi.companionSync();
      setPage(result);
      if (!draft || draft.expectedRevision === result.revision) setNotice("refreshed");
    } catch { setError("Could not refresh sync status. Check the controller and try again."); }
    finally { setBusy(undefined); }
  }

  async function save() {
    if (!page || !draft || blocked) return;
    setConfirm(false); setBusy("save"); setNotice(undefined); setError(null);
    try {
      const saved = await setupApi.saveCompanionSync(draft);
      setPage({ ...page, ...saved }); setDraft(undefined);
      if (!page.enabled && !Object.keys(saved.options).length && document.activeElement === submit.current) refreshButton.current?.focus();
      setNotice("saved");
    } catch (reason) {
      setError(reason instanceof SetupRequestError && reason.status === 409 ?
        "Settings or connections changed. Refresh sync status before saving." :
        "Could not save catalog sync. Check the connections and refresh sync status before retrying.");
    } finally { setBusy(undefined); }
  }

  const apps = arrIntegrations.filter(({ kind }) => page?.options[kind]).map(({ name }) => name);
  return <section aria-label="Companion catalog sync" className="catalog-sync"
    data-settings-summary={page ? apps.length ? `Saved for ${apps.join(" and ")}` : "Off" : undefined}>
    <PendingButton ref={refreshButton} className="setup-secondary" pending={busy === "refresh"} blocked={Boolean(busy)}
      pendingLabel="Refreshing sync status…" onClick={() => void refresh()}>Refresh sync status</PendingButton>
    <p role="status">{busy === "load" ? <WorkingLabel>Loading catalog sync…</WorkingLabel> :
      busy === "refresh" ? "Refreshing sync status…" : notice === "refreshed" ? "Sync status refreshed." : ""}</p>
    <SyncAvailability page={page} connected={connected} />
    {page && (page.enabled || Object.keys(options).length || draft) ? <form className="setup-fields"
      data-settings-draft={saving ? "saving" : draft ? "dirty" : undefined}
      onSubmit={event => {
        event.preventDefault();
        if (blocked) return;
        submit.current?.focus();
        setConfirm(true);
      }}>
      <p>Sync new titles after the first scan and follow primary monitoring changes for managed titles.
        Backfill covers titles already present when you enable it. {safety}</p>
      {arrIntegrations.map(integration => <CompanionSyncPairFields key={integration.kind} integration={integration}
        pair={page.pairs[integration.kind]} choice={options[integration.kind]} enabled={connected && page.enabled}
        busy={Boolean(busy)} saved={page.options[integration.kind]} needsProfile={invalid.includes(integration)}
        onChange={choice => edit(integration.kind, choice)} />)}
      {conflict ? <StepError message="Another administrator or tab changed catalog sync. Reset changes to load the latest settings." />
        : invalid.map(({ kind, name }) => <p key={kind}>Choose a current companion profile for {name} or clear both options before saving.</p>)}
      <div className="setup-actions">
        <PendingButton ref={submit} className="setup-primary" type="submit" aria-haspopup="dialog"
          pending={saving} pendingLabel="Saving catalog sync…" blocked={blocked}>Save catalog sync</PendingButton>
        <ResetChanges disabled={Boolean(busy)} draft={{ section: "catalog sync", restore: () => {
          setDraft(undefined); setError(null); setNotice(undefined);
        } }} />
      </div>
    </form> : null}
    <p className={notice === "saved" ? "setup-success" : undefined} role="status">
      {saving ? "Saving catalog sync…" : notice === "saved" ? "Catalog sync settings saved." : ""}
    </p>
    <StepError message={error} />
    {confirm && page ? <SettingsDialog title="Apply catalog sync changes?" onClose={() => setConfirm(false)}
      returnFocusRef={submit} closeLabel="Cancel">
      <ul>{changes.map(({ name, kind }) =>
        <li key={kind}>{name}: {syncSummary(page.pairs[kind], options[kind])}</li>)}</ul>
      <p>Changes apply on the next controller pass. Turning sync off does not undo past changes. {safety}</p>
      <button type="button" className="setup-primary" onClick={() => void save()}>Confirm catalog sync</button>
    </SettingsDialog> : null}
  </section>;
}
