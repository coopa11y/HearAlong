import { CompanionInventoryFindings } from "./CompanionInventoryFindings.js";
import { RetryRead } from "./RetryRead.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { ResetChanges } from "./ResetChanges.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";
import { useCompanionInventory } from "./useCompanionInventory.js";

function InventoryOptionsForm({ inventory }: { inventory: ReturnType<typeof useCompanionInventory> }) {
  const { options, savedOptions, setOptions, save, saving, clearFeedback } = inventory;
  return (
    <form
      onChange={clearFeedback}
      data-settings-draft={saving ? "saving" : options !== savedOptions ? "dirty" : undefined}
      onSubmit={event => {
        event.preventDefault();
        void save();
      }}
    >
      <fieldset>
        <legend>Read-only inventory options</legend>
        <label>
          <input
            data-inventory-start
            type="checkbox"
            checked={options.ongoing}
            disabled={saving}
            aria-describedby="inventory-ongoing-description"
            onChange={event => {
              const ongoing = event.currentTarget.checked;
              setOptions(current => ({ ...current, ongoing }));
            }}
          />{" "}
          Monitor ongoing
        </label>
        <p id="inventory-ongoing-description">Report missing companions for newly imported, monitored media.</p>
        <label>
          <input
            type="checkbox"
            checked={options.backfill}
            disabled={saving}
            aria-describedby="inventory-backfill-description"
            onChange={event => {
              const backfill = event.currentTarget.checked;
              setOptions(current => ({ ...current, backfill }));
            }}
          />{" "}
          Backfill
        </label>
        <p id="inventory-backfill-description">Check your existing monitored library. No title list is required.</p>
      </fieldset>
      <div className="setup-actions">
        <PendingButton
          type="submit"
          className="setup-secondary"
          pending={saving}
          pendingLabel="Saving inventory options…"
        >
          Save inventory options
        </PendingButton>
        <ResetChanges
          disabled={saving}
          draft={{
            section: "inventory options",
            restore: () => {
              setOptions(savedOptions);
              clearFeedback();
            },
          }}
        />
      </div>
    </form>
  );
}

export function ArrIntegrationSettings({ view = "settings" }: { view?: "settings" | "activity" }) {
  const inventory = useCompanionInventory();
  const { page, savedOptions, findingsOpen, notice, error, mode, loading, pageNumber, load } = inventory;
  const saved = [savedOptions.ongoing && "Monitor ongoing", savedOptions.backfill && "Backfill"].filter(Boolean);
  return (
    <section
      aria-label="Media automation availability"
      data-settings-summary={page?.configured ? saved.join(" · ") || "Off" : undefined}
    >
      {view === "settings" ? <p>Companion inventory is off by default. It does not start searches.</p> : null}
      {!findingsOpen ? <p role="status">{notice}</p> : null}
      {error && !findingsOpen ? <p role="alert">{error}</p> : null}
      <RetryRead
        subject="inventory"
        failed={!page && Boolean(error)}
        loaded={Boolean(page)}
        destination="[data-inventory-start]"
        retry={inventory.retry}
      />
      {!page && !error ? (
        <p>
          <WorkingLabel>Loading inventory options…</WorkingLabel>
        </p>
      ) : null}
      {page?.configured === false ? (
        <p data-inventory-start tabIndex={-1}>
          Connect the Arr controller policy and state mounts to manage inventory here.
        </p>
      ) : null}
      {page?.configured ? (
        <>
          {view === "settings" ? (
            <InventoryOptionsForm inventory={inventory} />
          ) : (
            <>
              <p>
                {page.available
                  ? "The controller has reported inventory findings."
                  : "Waiting for the controller to report inventory."}
              </p>
              <button
                data-inventory-start
                type="button"
                className="setup-secondary"
                onClick={event => {
                  event.currentTarget.focus();
                  inventory.openFindings();
                }}
              >
                View inventory findings
              </button>
              {findingsOpen ? (
                <SettingsDialog title="Inventory findings" closeLabel="Close" onClose={inventory.closeFindings}>
                  <p role="status" aria-atomic="true">
                    {notice}
                  </p>
                  {error ? <p role="alert">{error}</p> : null}
                  <CompanionInventoryFindings
                    page={page}
                    mode={mode}
                    loading={loading}
                    pageNumber={pageNumber}
                    stale={Boolean(error)}
                    load={(action, next) => void load(action, next)}
                  />
                </SettingsDialog>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </section>
  );
}
