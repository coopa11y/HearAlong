import { useEffect, useState } from "react";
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

function RequestDialog({ finding, onClose, onQueued }: { finding: InventoryFinding; onClose: () => void; onQueued: (identity: string) => void }) {
  const { identity, label } = finding;
  const integration = identity.startsWith("tmdb:") ? "Radarr" : "Sonarr";
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function confirm() {
    if (busy) return;
    setBusy(true);
    setError("");
    try { await setupApi.requestCompanionSearch(identity); onQueued(identity); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "Could not send the request."); }
    finally { setBusy(false); }
  }
  return <SettingsDialog title="Search for companion audio" onClose={() => { if (!busy) onClose(); }}>
    <p>Request one search for <strong>{label ?? identity}</strong>{label ? ` (${identity})` : ""}. The companion {integration} instance chooses, downloads, and imports a file if it finds a match.
      HearAlong then verifies and prepares the audio. It will not change the primary media or repeat the search.</p>
    <p>Only request media you have the right to acquire.</p>
    <PendingButton className="setup-primary" pending={busy} pendingLabel="Sending request…" onClick={() => void confirm()}>Confirm one search</PendingButton>
    {error ? <p role="alert">{error}</p> : null}
  </SettingsDialog>;
}

export function CompanionSearchPanel({ findings, available }: { findings: InventoryFinding[]; available: boolean }) {
  const [status, setStatus] = useState<CompanionSearchStatus>();
  const [selected, setSelected] = useState<InventoryFinding>();
  const [notice, setNotice] = useState("");
  useEffect(() => {
    let active = true;
    let refreshing = false;
    async function refresh() {
      if (refreshing) return;
      refreshing = true;
      try {
        const next = await setupApi.companionSearchStatus();
        if (active) setStatus(next);
      } catch {
        if (active) setStatus(current => ({ enabled: false, accepting: false, requests: current?.requests ?? [] }));
      } finally { refreshing = false; }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);
  function queued(identity: string) {
    setStatus(current => current && { ...current, accepting: false, requests: [
      { identity, phase: "queued" }, ...current.requests.filter(row => row.identity !== identity),
    ] });
    setSelected(undefined);
    setNotice(`Search requested for ${identity}. Follow its progress in Search requests.`);
  }
  return <>
    <p role="status">{notice}</p>
    {findings.length ? <ul>{findings.map(finding => {
      const { identity, state, label } = finding;
      const alreadyRequested = status?.requests?.some(row => row.identity === identity);
      return <li key={identity}><strong>{label ?? identity}</strong>{label ? ` (${identity})` : ""}: {states[state] ?? state}
        {state === "missing" && (status?.enabled || alreadyRequested) ? <>{" "}
          <button type="button" className="setup-secondary" aria-label={`Search for companion audio for ${label ?? identity}`}
            aria-disabled={!status?.accepting || alreadyRequested || undefined}
            onClick={event => { if (status?.accepting && !alreadyRequested) { event.currentTarget.focus(); setSelected(finding); } }}>
            Search for companion audio
          </button></> : null}
      </li>;
    })}</ul> : <p>{available ? "No gaps were reported for this view." : "Waiting for the Arr controller to inventory media."}</p>}
    {status?.requests?.length ? <section aria-label="Search requests">
      <h3>Search requests</h3>
      <ul>{status.requests.map(({ identity, phase }) => <li key={identity}>{identity}: {phases[phase]}</li>)}</ul>
    </section> : null}
    {status && !status.enabled ? <p>Search requests are not enabled or the controller is unavailable. Inventory remains read-only.</p> : null}
    {status?.enabled && !status.accepting ? <p>The controller is processing requests. Wait for an available slot.</p> : null}
    {selected ? <RequestDialog finding={selected} onClose={() => setSelected(undefined)} onQueued={queued} /> : null}
  </>;
}
