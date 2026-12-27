import { useEffect, useState } from "react";
import type { LibraryScanStatus } from "@hearalong/shared";
import { libraryApi } from "../api/libraryApi.js";
import { hearAlongFetch } from "../api/request.js";
import { refreshAdvice, useLibraryRefresh } from "../library/useLibraryRefresh.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

// Health and catalog reads can complete independently. Do not hold the library
// display (or its next poll) behind an unreachable provider.
function poll(read: (signal: AbortSignal) => Promise<void>) {
  const controller = new AbortController();
  let timer: number | undefined;
  async function run() {
    await read(controller.signal);
    if (!controller.signal.aborted) timer = window.setTimeout(() => void run(), 8_000);
  }
  void run();
  return () => {
    controller.abort();
    window.clearTimeout(timer);
  };
}

export function ServerLibraryActivity({ server, name }: { server: string; name: string }) {
  const [scan, setScan] = useState<LibraryScanStatus>();
  const [provider, setProvider] = useState<"checking" | "available" | "unavailable">("checking");
  const refresh = useLibraryRefresh(server, name);
  const refreshBusy = refresh.phase !== "idle" || Boolean(scan?.scanning);
  useEffect(
    () =>
      poll(async signal => {
        const health = await hearAlongFetch(`/api/media-server/health?server=${encodeURIComponent(server)}`, {
          signal,
        }).catch(() => null);
        if (!signal.aborted) setProvider(health?.ok ? "available" : "unavailable");
      }),
    [server],
  );

  // The manual refresh owns scan polling until it finishes. Abort the older
  // background read so it cannot replace a newly verified result.
  const manual = refresh.phase !== "idle";
  useEffect(() => {
    if (manual) return;
    return poll(async signal => {
      const next = await libraryApi.scanStatus(signal, server).catch(() => undefined);
      if (!signal.aborted) setScan(next);
    });
  }, [manual, server]);

  async function refreshNow() {
    if (refreshBusy) return;
    const result = await refresh.start();
    if (result) setScan(result);
  }

  return (
    <section className="settings-panel setup-surface" aria-label={name}>
      <h2>{name}</h2>
      <h3 id="activity-provider" tabIndex={-1}>
        Media server connection
      </h3>
      <p>
        {provider === "checking" ? (
          <WorkingLabel>Checking the connection…</WorkingLabel>
        ) : provider === "available" ? (
          "Available"
        ) : (
          "Unavailable"
        )}
      </p>
      <h3 id="activity-library" tabIndex={-1}>
        Library refresh
      </h3>
      <dl className="library-refresh-summary">
        <div>
          <dt>Current state</dt>
          <dd>
            {refresh.phase === "starting"
              ? "Starting"
              : refresh.phase === "running" || scan?.scanning
                ? "Running"
                : scan?.lastFailureAt
                  ? "Needs attention"
                  : scan
                    ? "Idle"
                    : "Unavailable"}
          </dd>
        </div>
        <div>
          <dt>Last metadata scan</dt>
          <dd>{scan?.lastScanAt ? new Date(scan.lastScanAt).toLocaleString() : "Not yet recorded"}</dd>
        </div>
        <div>
          <dt>Companion availability last verified</dt>
          <dd>{scan?.lastVerifiedAt ? new Date(scan.lastVerifiedAt).toLocaleString() : "Not yet verified"}</dd>
        </div>
        {scan?.lastFailureAt ? (
          <div>
            <dt>Last failed or interrupted refresh</dt>
            <dd>
              {new Date(scan.lastFailureAt).toLocaleString()}
              {scan.failureLimit ? " " + refreshAdvice(scan) : null}
            </dd>
          </div>
        ) : null}
      </dl>
      {scan?.availabilityStale && !refreshBusy ? (
        <p>Audio sources changed. Refresh now to verify companion availability.</p>
      ) : null}
      <PendingButton
        className="setup-secondary"
        aria-label={`Refresh now for ${name}`}
        pending={refresh.phase !== "idle"}
        blocked={Boolean(scan?.scanning)}
        pendingLabel="Refreshing library…"
        onClick={() => void refreshNow()}
      >
        Refresh now
      </PendingButton>
      <p role="status" aria-atomic="true">
        {refresh.message}
      </p>
    </section>
  );
}
