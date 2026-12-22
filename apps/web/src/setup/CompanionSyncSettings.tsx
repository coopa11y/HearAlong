import type { CompanionSyncPage } from "@hearalong/shared";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";
import { arrIntegrations } from "./arrConnectionLabels.js";
import { CompanionSyncPairFields } from "./CompanionSyncPairFields.js";
import { syncSummary } from "./companionSyncChoices.js";
import { useCompanionSync } from "./useCompanionSync.js";
import { ResetChanges } from "./ResetChanges.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { StepError } from "./SetupShell.js";

const safety =
  "HearAlong never starts a search or deletes media during sync. Radarr and Sonarr can still download monitored titles through RSS.";

function SyncAvailability({ page, connected }: { page: CompanionSyncPage | undefined; connected: boolean }) {
  if (!connected)
    return <p>While Arr Automation is inactive, you can turn off saved sync options but cannot enable new ones.</p>;
  if (!page || page.enabled) return null;
  return (
    <p>
      Sync is unavailable. Check the Arr controller and refresh. If needed, set <code>HEARALONG_COMPANION_SYNC=1</code>{" "}
      for the app and controller, then recreate both services.
    </p>
  );
}

export function CompanionSyncSettings({ connected = true }: { connected?: boolean }) {
  const {
    page,
    options,
    draft,
    changes,
    invalid,
    conflict,
    busy,
    saving,
    blocked,
    notice,
    error,
    submit,
    refreshButton,
    refresh,
    confirm,
    setConfirm,
    edit,
    save,
    reset,
  } = useCompanionSync();
  const apps = arrIntegrations.filter(({ kind }) => page?.options[kind]).map(({ name }) => name);
  return (
    <section
      aria-label="Companion catalog sync"
      className="catalog-sync"
      data-settings-summary={page ? (apps.length ? `Saved for ${apps.join(" and ")}` : "Off") : undefined}
    >
      <PendingButton
        ref={refreshButton}
        className="setup-secondary"
        pending={busy === "refresh"}
        blocked={Boolean(busy)}
        pendingLabel="Refreshing sync status…"
        onClick={() => void refresh()}
      >
        Refresh sync status
      </PendingButton>
      <p role="status">
        {busy === "load" ? (
          <WorkingLabel>Loading catalog sync…</WorkingLabel>
        ) : busy === "refresh" ? (
          "Refreshing sync status…"
        ) : notice === "refreshed" ? (
          "Sync status refreshed."
        ) : (
          ""
        )}
      </p>
      <SyncAvailability page={page} connected={connected} />
      {page && (page.enabled || Object.keys(options).length || draft) ? (
        <form
          className="setup-fields"
          data-settings-draft={saving ? "saving" : draft ? "dirty" : undefined}
          onSubmit={event => {
            event.preventDefault();
            if (blocked) return;
            submit.current?.focus();
            setConfirm(true);
          }}
        >
          <p>
            Sync new titles after the first scan and follow primary monitoring changes for managed titles. Backfill
            covers titles already present when you enable it. {safety}
          </p>
          {arrIntegrations.map(integration => (
            <CompanionSyncPairFields
              key={integration.kind}
              integration={integration}
              pair={page.pairs[integration.kind]}
              choice={options[integration.kind]}
              enabled={connected && page.enabled}
              busy={Boolean(busy)}
              saved={page.options[integration.kind]}
              needsProfile={invalid.includes(integration)}
              onChange={choice => edit(integration.kind, choice)}
            />
          ))}
          {conflict ? (
            <StepError message="Another administrator or tab changed catalog sync. Reset changes to load the latest settings." />
          ) : (
            invalid.map(({ kind, name }) => (
              <p key={kind}>Choose a current companion profile for {name} or clear both options before saving.</p>
            ))
          )}
          <div className="setup-actions">
            <PendingButton
              ref={submit}
              className="setup-primary"
              type="submit"
              aria-haspopup="dialog"
              pending={saving}
              pendingLabel="Saving catalog sync…"
              blocked={blocked}
            >
              Save catalog sync
            </PendingButton>
            <ResetChanges
              disabled={Boolean(busy)}
              draft={{
                section: "catalog sync",
                restore: reset,
              }}
            />
          </div>
        </form>
      ) : null}
      <p className={notice === "saved" ? "setup-success" : undefined} role="status">
        {saving ? "Saving catalog sync…" : notice === "saved" ? "Catalog sync settings saved." : ""}
      </p>
      <StepError message={error} />
      {confirm && page ? (
        <SettingsDialog
          title="Apply catalog sync changes?"
          onClose={() => setConfirm(false)}
          returnFocusRef={submit}
          closeLabel="Cancel"
        >
          <ul>
            {changes.map(({ name, kind }) => (
              <li key={kind}>
                {name}: {syncSummary(page.pairs[kind], options[kind])}
              </li>
            ))}
          </ul>
          <p>Changes apply on the next controller pass. Turning sync off does not undo past changes. {safety}</p>
          <button type="button" className="setup-primary" onClick={() => void save()}>
            Confirm catalog sync
          </button>
        </SettingsDialog>
      ) : null}
    </section>
  );
}
