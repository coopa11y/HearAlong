import { useEffect, useState } from "react";
import type { LibraryScanStatus } from "@hearalong/shared";
import { libraryApi } from "../api/libraryApi.js";
import { hearAlongFetch } from "../api/request.js";
import { useLibraryRefresh } from "../library/useLibraryRefresh.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

export function ServerLibraryActivity({ server, name }: { server: string; name: string }) {
  const [scan, setScan] = useState<LibraryScanStatus>();
  const [provider, setProvider] = useState<"checking" | "available" | "unavailable">("checking");
  const refresh = useLibraryRefresh(server, name);
  const refreshBusy = refresh.phase !== "idle" || Boolean(scan?.scanning);
  useEffect(() => {
    const abort = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      const [next, health] = await Promise.allSettled([
        libraryApi.scanStatus(abort.signal, server),
        hearAlongFetch(`/api/media-server/health?server=${encodeURIComponent(server)}`, { signal: abort.signal }),
      ]);
      if (!abort.signal.aborted) {
        setScan(next.status === "fulfilled" ? next.value : undefined);
        setProvider(health.status === "fulfilled" && health.value.ok ? "available" : "unavailable");
      }
      pending = false;
    };
    void refresh();
    const interval = window.setInterval(() => void refresh(), 8_000);
    return () => { abort.abort(); window.clearInterval(interval); };
  }, [server]);

  async function refreshNow() {
    if (refreshBusy) return;
    const result = await refresh.start();
    if (result) setScan(result);
  }

  return <section className="settings-panel setup-surface" aria-label={name}>
    <h3>{name}</h3>
    <h4 id="activity-provider" tabIndex={-1}>Media server connection</h4>
    <p>{provider === "checking" ? <WorkingLabel>Checking the connection…</WorkingLabel> : provider === "available" ? "Available" : "Unavailable"}</p>
    <h4 id="activity-library" tabIndex={-1}>Library refresh</h4>
    <dl className="library-refresh-summary">
      <div><dt>Current state</dt><dd>{refresh.phase === "starting" ? "Starting"
        : refresh.phase === "running" || scan?.scanning ? "Running" : scan?.lastFailureAt ? "Needs attention" : scan ? "Idle" : "Unavailable"}</dd></div>
      <div><dt>Last successful refresh</dt><dd>{scan?.lastScanAt ? new Date(scan.lastScanAt).toLocaleString() : "Not yet recorded"}</dd></div>
      {scan?.lastFailureAt ? <div><dt>Last failed or interrupted refresh</dt><dd>{new Date(scan.lastFailureAt).toLocaleString()}</dd></div> : null}
    </dl>
    <PendingButton className="setup-secondary" aria-label={`Refresh now for ${name}`}
      pending={refresh.phase !== "idle"} blocked={Boolean(scan?.scanning)}
      pendingLabel="Refreshing library…"
      onClick={() => void refreshNow()}>Refresh now</PendingButton>
    <p role="status" aria-atomic="true">{refresh.message}</p>
  </section>;
}
