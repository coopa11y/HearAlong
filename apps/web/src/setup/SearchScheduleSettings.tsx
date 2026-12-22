import { useRef, useState } from "react";
import type { SearchScheduleOptions, SearchSchedulePage } from "@hearalong/shared";
import { searchApi } from "../api/searchApi.js";
import { PendingButton } from "../components/PendingButton.js";
import { ResetChanges } from "./ResetChanges.js";
import { SearchScheduleFields } from "./SearchScheduleFields.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { StepError } from "./SetupShell.js";
import { useSearchSchedule } from "./useSearchSchedule.js";

function selectionProblem(page: SearchSchedulePage, options: SearchScheduleOptions) {
  if (!options.enabled) return null;
  if (!options.radarr && !options.sonarr) return "Select a companion app before saving.";
  if ((options.radarr && !page.pairs.radarr) || (options.sonarr && !page.pairs.sonarr)) {
    return "Reconnect the selected apps or clear unavailable choices before saving.";
  }
  return null;
}

function Scope({ options, paused }: { options: SearchScheduleOptions; paused: boolean }) {
  return (
    <>
      <p>
        Allow these companion apps to search every {options.intervalHours}{" "}
        {options.intervalHours === 1 ? "hour" : "hours"} for{" "}
        {options.backfill ? "new and existing titles" : "new titles only"}:
      </p>
      <ul>
        {options.radarr ? <li>Radarr: up to {options.moviesPerRun} movie searches per run</li> : null}
        {options.sonarr ? <li>Sonarr: up to {options.episodesPerRun} episode searches per run</li> : null}
      </ul>
      <p>
        Daily limit across both apps: {options.dailyLimit}. Only request media you have the right to acquire. Arr
        handles downloads and imports. HearAlong does not search the primary apps or change primary files.
      </p>
      {paused ? <p>Saved changes will not resume the paused schedule.</p> : null}
    </>
  );
}

type EditorProps = {
  page: SearchSchedulePage;
  connected: boolean;
  request: ReturnType<typeof useSearchSchedule>;
};

type Draft = Pick<SearchSchedulePage, "revision" | "options" | "approval">;

function changedSinceEdit(page: SearchSchedulePage, draft?: Draft) {
  if (!draft) return false;
  return draft.revision !== page.revision || (draft.options.enabled && draft.approval !== page.approval);
}

function Editor({ page, connected, request }: EditorProps) {
  const [draft, setDraft] = useState<Draft>();
  const [confirm, setConfirm] = useState(false);
  const saveButton = useRef<HTMLButtonElement>(null);
  const { pending, submit, clearNotice, needsRefresh } = request;
  const options = draft?.options ?? page.options;
  const offline = !connected || !page.available;
  const conflict = changedSinceEdit(page, draft);
  const problem = selectionProblem(page, options);
  const busy = pending !== null;
  const blocked = Boolean(
    busy || needsRefresh || conflict || problem || (offline && options.enabled) || (!draft && !page.requiresApproval),
  );

  function change(update: Partial<SearchScheduleOptions>) {
    if (busy) return;
    const next = { ...options, ...update };
    if (update.radarr === false) next.moviesPerRun = page.options.moviesPerRun;
    if (update.sonarr === false) next.episodesPerRun = page.options.episodesPerRun;
    const unchanged =
      (!next.enabled && !page.options.enabled) ||
      (Object.keys(next) as (keyof SearchScheduleOptions)[]).every(key => next[key] === page.options[key]);
    const { revision, approval } = draft ?? page;
    setDraft(unchanged ? undefined : { revision, approval, options: next });
    clearNotice();
  }

  async function save() {
    if (blocked) return;
    setConfirm(false);
    const updated = options.enabled ? options : { ...page.options, enabled: false };
    const saved = await submit(
      "save",
      () => searchApi.saveSearchSchedule(page.revision, updated, page.approval),
      updated.enabled
        ? "Scheduled searches saved. Check Server activity for the next run."
        : "Scheduled searches disabled.",
    );
    if (saved) setDraft(undefined);
  }

  return (
    <form
      className="setup-fields"
      data-settings-draft={pending === "save" ? "saving" : draft ? "dirty" : undefined}
      onSubmit={event => {
        event.preventDefault();
        if (blocked || !event.currentTarget.checkValidity()) return;
        saveButton.current?.focus();
        setConfirm(true);
      }}
    >
      {offline ? (
        <p>
          Scheduled searches are unavailable. Check Arr Automation and the controller. Set{" "}
          <code>HEARALONG_UI_COMPANION_SEARCH=1</code> and <code>HEARALONG_COMPANION_SEARCH=1</code> for search access.
          You can still turn off a saved schedule.
        </p>
      ) : null}
      {page.requiresApproval ? (
        <p>Connections changed. Verify the selected Arr connections with the owner before saving the schedule again.</p>
      ) : null}
      {page.paused ? <p>Paused. Resume searches from Server activity.</p> : null}
      <label className="settings-check">
        <input
          type="checkbox"
          checked={options.enabled}
          disabled={busy || (offline && !page.options.enabled)}
          onChange={event => change({ enabled: event.currentTarget.checked })}
        />
        Enable scheduled searches
      </label>
      {options.enabled ? (
        <SearchScheduleFields options={options} pairs={page.pairs} change={change} locked={busy || offline} />
      ) : null}
      {problem && !offline ? <p>{problem}</p> : null}
      {conflict ? (
        <StepError message="The schedule or Arr connections changed. Reset changes to load the latest settings." />
      ) : null}
      <div className="setup-actions">
        <PendingButton
          ref={saveButton}
          type="submit"
          className="setup-primary"
          aria-haspopup="dialog"
          pending={pending === "save"}
          pendingLabel="Saving schedule…"
          blocked={blocked}
        >
          Save scheduled searches
        </PendingButton>
        <ResetChanges
          disabled={busy}
          draft={{
            section: "scheduled searches",
            restore: () => {
              setDraft(undefined);
              clearNotice();
            },
          }}
        />
      </div>
      {confirm ? (
        <SettingsDialog
          title="Apply scheduled searches?"
          closeLabel="Cancel"
          returnFocusRef={saveButton}
          onClose={() => setConfirm(false)}
        >
          {options.enabled ? (
            <Scope options={options} paused={page.paused} />
          ) : (
            <p>Stop future scheduled searches. Existing requests, downloads and imports can still finish.</p>
          )}
          <button type="button" className="setup-primary" disabled={blocked} onClick={() => void save()}>
            Confirm scheduled searches
          </button>
        </SettingsDialog>
      ) : null}
    </form>
  );
}

function scheduleSummary(page: SearchSchedulePage, connected: boolean) {
  if (!page.options.enabled) return "Off";
  if (!connected || !page.available) return "Saved schedule unavailable. Check Arr Automation.";
  if (page.requiresApproval) return "Connections changed. Review the schedule.";
  if (page.paused) return "Paused. Resume searches from Server activity.";
  const hours = page.options.intervalHours;
  return `On · Every ${hours} ${hours === 1 ? "hour" : "hours"} · Up to ${page.options.dailyLimit} per day`;
}

export function SearchScheduleSettings({ connected }: { connected: boolean }) {
  const request = useSearchSchedule();
  const { page, pending, refresh, error, notice } = request;
  return (
    <section
      className="search-schedule"
      aria-label="Scheduled search settings"
      data-settings-summary={page ? scheduleSummary(page, connected) : undefined}
    >
      <PendingButton
        className="setup-secondary"
        pending={pending === "refresh"}
        blocked={Boolean(pending)}
        pendingLabel="Refreshing schedule…"
        onClick={() => void refresh()}
      >
        Refresh search schedule
      </PendingButton>
      {page ? <Editor page={page} connected={connected} request={request} /> : null}
      <p role="status" aria-atomic="true">
        {notice}
      </p>
      <StepError message={error} />
    </section>
  );
}
