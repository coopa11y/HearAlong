import { useEffect, useRef, useState } from "react";
import type { CompanionSearchPhase, CompanionSearchStatus, InventoryFinding } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { PendingButton } from "../components/PendingButton.js";

const states: Record<string, string> = {
  "title-not-added": "Not added to the companion library",
  "episode-not-listed": "Episode not listed",
  "not-monitored": "Not monitored in the companion library",
  missing: "Monitored but missing a companion file",
};
const phases: Record<CompanionSearchPhase, string> = {
  queued: "Queued for the controller",
  dispatching: "Checking and sending the request",
  "waiting-import": "Waiting for Arr to import a companion",
  preparing: "Imported; verifying and preparing the audio",
  ready: "Companion audio ready",
  review: "Needs review; HearAlong will not search again automatically",
};

function RequestDialog({ finding, eligible, onClose, onQueued }: { finding: InventoryFinding; eligible: boolean; onClose: () => void; onQueued: (identity: string) => void }) {
  const { identity, label } = finding;
  const integration = identity.startsWith("tmdb:") ? "Radarr" : "Sonarr";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function confirm() {
    if (busy || !eligible) return;
    setBusy(true);
    setError("");
    try {
      const result = await setupApi.requestCompanionSearch(identity);
      if (!result.queued) throw new Error("The controller did not queue this request. Check the latest inventory and try again.");
      onQueued(identity);
    }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not send the request."); }
    finally { setBusy(false); }
  }
  return <SettingsDialog title="Search for companion audio" onClose={onClose} focusFallback="#companion-search-actions">
    <p>Request one search for <strong>{label ?? identity}</strong>{label ? ` (${identity})` : ""}. The companion {integration} instance chooses, downloads, and imports a file if it finds a match.
      HearAlong then verifies and prepares the audio. It will not change the primary media or repeat the search.</p>
    <p>Only request media you have the right to acquire.</p>
    {!eligible && !busy ? <p role="status">This search is no longer available. Close this dialog and check the latest inventory and requests.</p> : null}
    <PendingButton className="setup-primary" data-settings-draft={busy ? "saving" : undefined} blocked={!eligible} pending={busy} pendingLabel="Sending request…" onClick={() => void confirm()}>Confirm one search</PendingButton>
    {error ? <p role="alert">{error}</p> : null}
  </SettingsDialog>;
}

export function CompanionSearchPanel({ findings, available }: { findings: InventoryFinding[]; available: boolean }) {
  const [status, setStatus] = useState<CompanionSearchStatus>();
  const [selected, setSelected] = useState<InventoryFinding>();
  const [notice, setNotice] = useState("");
  const revision = useRef(0);
  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      const requestedAt = revision.current;
      try {
        const next = await setupApi.companionSearchStatus();
        if (active && revision.current === requestedAt) setStatus(next);
      } catch {
        if (active && revision.current === requestedAt) setStatus(current => ({ enabled: false, accepting: false, requests: current?.requests ?? [] }));
      } finally { refreshing = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  function queued(identity: string) {
    revision.current++;
    setStatus(current => current && { ...current, accepting: false, requests: [
      { identity, phase: "queued" }, ...current.requests.filter(row => row.identity !== identity),
    ] });
    setSelected(undefined);
    setNotice(`Search requested for ${identity}. Follow its progress in Search requests.`);
  }
  const requested = new Set(status?.requests?.map(row => row.identity));
  function canRequest(finding: InventoryFinding) {
    return available && finding.state === "missing" && Boolean(status?.enabled && status.accepting) && !requested.has(finding.identity);
  }
  return <>
    <p role="status">{notice}</p>
    {findings.length ? <ul>{findings.map(finding => {
      const { identity, state, label } = finding;
      const eligible = canRequest(finding);
      return <li key={identity}><strong>{label ?? identity}</strong>{label ? ` (${identity})` : ""}: {states[state] ?? state}
        {state === "missing" && (status?.enabled || requested.has(identity)) ? <>{" "}
          <button type="button" className="setup-secondary" aria-label={`Search for companion audio for ${label ?? identity}`}
            aria-disabled={!eligible || undefined}
            onClick={event => { if (eligible) { event.currentTarget.focus(); setSelected(finding); } }}>
            Search for companion audio
          </button></> : null}
      </li>;
    })}</ul> : <p>{available ? "No gaps were reported for this view." : "Waiting for the Arr controller to inventory media."}</p>}
    {status?.requests?.length ? <section aria-label="Search requests">
      <h3>Search requests</h3>
      <ul>{status.requests.map(({ identity, phase }) => <li key={identity}>{identity}: {phases[phase]}</li>)}</ul>
    </section> : null}
    {findings.length && !available ? <p>Inventory is unavailable. Refresh findings before requesting a search.</p> : null}
    {status && !status.enabled ? <p>Search requests are not enabled or the controller is unavailable. Inventory remains read-only.</p> : null}
    {status?.enabled && !status.accepting ? <p>The controller is processing requests. Wait for an available slot.</p> : null}
    {selected ? <RequestDialog finding={selected} eligible={findings.some(finding =>
      finding.identity === selected.identity && canRequest(finding))} onClose={() => setSelected(undefined)} onQueued={queued} /> : null}
  </>;
}
