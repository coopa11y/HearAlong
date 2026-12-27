import { useRef, useState } from "react";
import type { SearchScheduleAction, SearchSchedulePage, SearchScheduleReport } from "@hearalong/shared";
import { searchApi } from "../api/searchApi.js";
import { PendingButton } from "../components/PendingButton.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { StepError } from "../setup/SetupShell.js";
import { useSearchSchedule } from "../setup/useSearchSchedule.js";

const messages = {
  pause: "Scheduled searches paused. Existing work can still finish.",
  resume: "Scheduled searches resumed.",
  run: "One run requested. Refresh the schedule to check progress.",
};

function timestamp(seconds: number) {
  const date = new Date(seconds * 1000);
  return <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>;
}

function SearchReport({ report, limit }: { report: SearchScheduleReport; limit: number }) {
  return (
    <>
      <p>{report.reason}</p>
      <dl className="library-refresh-summary">
        <div>
          <dt>Next run</dt>
          <dd>{report.nextRun ? timestamp(report.nextRun) : "Not scheduled"}</dd>
        </div>
        <div>
          <dt>Eligible titles</dt>
          <dd>{report.eligible}</dd>
        </div>
        <div>
          <dt>In cooldown</dt>
          <dd>{report.cooldown}</dd>
        </div>
        <div>
          <dt>Daily allowance used</dt>
          <dd>
            {report.used} of {limit}
          </dd>
        </div>
        <div>
          <dt>Companion downloads</dt>
          <dd>{report.downloads ?? "Unavailable"}</dd>
        </div>
        <div>
          <dt>Pending imports</dt>
          <dd>{report.pendingImports}</dd>
        </div>
        <div>
          <dt>Last run</dt>
          <dd>{report.lastRun ? timestamp(report.lastRun) : "Not yet recorded"}</dd>
        </div>
        <div>
          <dt>Search results</dt>
          <dd>
            {report.submitted} submitted, {report.skipped} skipped
          </dd>
        </div>
        <div>
          <dt>Last checked</dt>
          <dd>{timestamp(report.checkedAt)}</dd>
        </div>
      </dl>
    </>
  );
}

function Preview({ report, close }: { report: SearchScheduleReport; close: () => void }) {
  return (
    <SettingsDialog title="Preview next run" onClose={close}>
      <p>
        This is a snapshot of up to 20 candidates as of {timestamp(report.checkedAt)}. Previewing does not start a
        search. The controller rechecks eligibility and limits before sending requests.
      </p>
      <p>{report.reason}</p>
      {report.preview.length ? (
        <ul className="search-schedule">
          {report.preview.map(({ identity, label }) => (
            <li key={identity}>
              {label || identity}
              {label ? " (" + identity + ")" : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p>No candidates were reported.</p>
      )}
    </SettingsDialog>
  );
}

function missingPair({ options, pairs }: SearchSchedulePage) {
  return (options.radarr && !pairs.radarr) || (options.sonarr && !pairs.sonarr);
}

function stateMessage(page: SearchSchedulePage, owner: boolean) {
  const settingsPath = owner
    ? "Admin settings > Plugins > Manage Arr Automation > Scheduled searches"
    : "Admin settings > Plugins > Scheduled searches";
  if (!page.available) return "Search controller unavailable. Check Arr Automation and refresh the schedule.";
  if (page.requiresApproval)
    return "Connections changed. Review the selected apps and save again in " + settingsPath + ".";
  if (!page.options.enabled) return "Scheduled searches are off. Configure them in " + settingsPath + ".";
  if (missingPair(page)) return "An Arr pair is unavailable. Reconnect the selected apps, then refresh the schedule.";
  if (page.paused) return "Scheduled searches are paused.";
  if (page.requested) return "A run is pending.";
  if (!page.report) return "Waiting for the controller. Refresh the schedule for a current report.";
  return page.report.running ? "Search run in progress." : "Scheduled searches are on.";
}

function Actions({ page, request }: { page: SearchSchedulePage; request: ReturnType<typeof useSearchSchedule> }) {
  const [dialog, setDialog] = useState<"preview" | "run">();
  const runButton = useRef<HTMLButtonElement>(null);
  const { pending, submit, needsRefresh } = request;
  const { options, report, paused } = page;
  const blocked = needsRefresh || Boolean(pending);
  const inactive = !page.available || page.requiresApproval || missingPair(page);
  const runBlocked = blocked || inactive || paused || page.requested || !report || report.running;
  const toggle = paused ? "resume" : "pause";

  function control(action: SearchScheduleAction) {
    if (blocked || (action === "run" && runBlocked)) return;
    setDialog(undefined);
    void submit(action, () => searchApi.controlSearchSchedule(page.revision, action), messages[action]);
  }

  return (
    <>
      <div className="setup-actions">
        <PendingButton
          className="setup-secondary"
          pending={pending === toggle}
          blocked={blocked || (paused && inactive)}
          pendingLabel={paused ? "Resuming…" : "Pausing…"}
          onClick={() => control(toggle)}
        >
          {paused ? "Resume searches" : "Pause searches"}
        </PendingButton>
        <button
          type="button"
          className="setup-secondary"
          disabled={!report || blocked}
          aria-haspopup="dialog"
          onClick={event => {
            event.currentTarget.focus();
            setDialog("preview");
          }}
        >
          Preview next run
        </button>
        <PendingButton
          ref={runButton}
          className="setup-primary"
          pending={pending === "run"}
          pendingLabel="Requesting run…"
          blocked={runBlocked}
          aria-haspopup="dialog"
          onClick={() => setDialog("run")}
        >
          Run now
        </PendingButton>
      </div>
      {dialog === "preview" && report ? <Preview report={report} close={() => setDialog(undefined)} /> : null}
      {dialog === "run" ? (
        <SettingsDialog
          title="Run scheduled searches now?"
          closeLabel="Cancel"
          returnFocusRef={runButton}
          onClose={() => setDialog(undefined)}
        >
          <p>
            Request one run for {options.backfill ? "new and existing titles" : "new titles only"}. The usual interval
            is skipped, but allowed hours, daily limits, cooldowns, storage and queue checks still apply.
          </p>
          <ul>
            {options.radarr ? <li>Companion Radarr: up to {options.moviesPerRun} movie searches</li> : null}
            {options.sonarr ? <li>Companion Sonarr: up to {options.episodesPerRun} episode searches</li> : null}
          </ul>
          <p>Arr may download and import matches. Only request media you have the right to acquire.</p>
          <button type="button" className="setup-primary" disabled={runBlocked} onClick={() => control("run")}>
            Confirm run
          </button>
        </SettingsDialog>
      ) : null}
    </>
  );
}

export function SearchScheduleActivity({ owner = false }: { owner?: boolean }) {
  const request = useSearchSchedule();
  const { page, pending, refresh, notice, error } = request;
  return (
    <section className="search-schedule" aria-labelledby="scheduled-activity">
      <div className="settings-section-actions">
        <h3 id="scheduled-activity">Scheduled searches</h3>
        <PendingButton
          className="setup-secondary"
          pending={pending === "refresh"}
          blocked={Boolean(pending)}
          pendingLabel="Refreshing schedule…"
          onClick={() => void refresh()}
        >
          Refresh search schedule
        </PendingButton>
      </div>
      {page ? <p>{stateMessage(page, owner)}</p> : null}
      {page?.options.enabled ? <Actions request={request} page={page} /> : null}
      <p role="status" aria-atomic="true">
        {notice}
      </p>
      <StepError message={error} />
      {page?.report && page.options.enabled ? (
        <SearchReport report={page.report} limit={page.options.dailyLimit} />
      ) : null}
    </section>
  );
}
