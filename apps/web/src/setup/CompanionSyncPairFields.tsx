import { useId } from "react";
import type { CompanionSyncChoice, CompanionSyncPair } from "@hearalong/shared";
import type { ArrIntegration } from "./arrConnectionLabels.js";
import { syncProfile } from "./companionSyncChoices.js";
import { IssuePages } from "../components/IssuePages.js";
import { setupApi } from "../api/setupApi.js";

const stateLabels = {
  ready: "Ready",
  running: "Sync in progress",
  disabled: "Sync off",
  unavailable: "Status unavailable. Check both connections and refresh.",
  review: "Needs review. Check the connections and companion quality profile.",
};

const nextSteps = {
  monitor: "Check monitoring in the companion app.",
  add: "Check whether the title was added. Add it manually if missing.",
  invalid: "Verify the title and its library folder.",
};

function LastCheck({ pair, integration }: { pair: CompanionSyncPair; integration: ArrIntegration }) {
  const provider = integration.name;
  const date = new Date(pair.checkedAt * 1000);
  return (
    <div>
      <strong>
        Last report: {pair.state === "review" && pair.failed ? "Titles need review." : stateLabels[pair.state]}
      </strong>
      {pair.checkedAt > 0 ? (
        <p className="field-hint">
          Last checked <time dateTime={date.toISOString()}>{date.toLocaleString()}</time>. Totals: {pair.added} added,{" "}
          {pair.updated} updated, {pair.skipped} skipped, {pair.failed} failed.
        </p>
      ) : null}
      {pair.issues?.length ? (
        <details>
          <summary>
            Review {provider} sync issues ({pair.failed})
          </summary>
          <p>HearAlong holds uncertain changes instead of submitting them again.</p>
          <IssuePages
            name={`${provider} sync issues`}
            total={pair.failed}
            initial={pair.issues}
            revision={pair.issueRevision}
            load={offset => setupApi.syncIssues(integration.kind, pair.issueRevision ?? "", offset)}
          >
            {issues => (
              <ul>
                {issues.map(issue => (
                  <li key={issue.externalId}>
                    {issue.title} ({provider === "Radarr" ? "TMDB" : "TVDB"} {issue.externalId}):{" "}
                    {nextSteps[issue.reason]}
                  </li>
                ))}
              </ul>
            )}
          </IssuePages>
        </details>
      ) : null}
    </div>
  );
}

type PairFields = {
  integration: ArrIntegration;
  pair: CompanionSyncPair | undefined;
  choice: CompanionSyncChoice | undefined;
  enabled: boolean;
  busy: boolean;
  saved: CompanionSyncChoice | undefined;
  needsProfile: boolean;
  onChange: (next: CompanionSyncChoice | undefined) => void;
};

function SyncProfile({
  name,
  pair,
  choice,
  available,
  needsProfile,
  onChange,
}: {
  name: string;
  pair: CompanionSyncPair | undefined;
  choice: CompanionSyncChoice;
  available: boolean;
  needsProfile: boolean;
  onChange: (next: CompanionSyncChoice) => void;
}) {
  const hint = useId();
  const profile = syncProfile(pair, choice);
  return (
    <>
      <label className="setup-field">
        <span>{name} companion quality profile</span>
        <select
          required={needsProfile}
          value={profile?.id ?? ""}
          disabled={!available}
          aria-describedby={hint}
          onChange={event => {
            if (pair) onChange({ ...choice, pin: pair.pin, profileId: Number(event.currentTarget.value) });
          }}
        >
          <option disabled value="">
            Choose a profile
          </option>
          {pair?.profiles.map(item => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <p id={hint} className="field-hint">
        {!available
          ? "You can still turn off sync options while this pair is unavailable."
          : choice.profileId && !profile
            ? "The connection or profile changed. Choose a profile again to resume."
            : "Used only for new additions. Existing profiles stay unchanged."}
      </p>
    </>
  );
}

function scopeFields({ choice, saved, pair }: PairFields) {
  return (
    choice ?? { ongoing: false, backfill: false, pin: saved?.pin ?? pair?.pin ?? "", profileId: saved?.profileId ?? 0 }
  );
}

export function CompanionSyncPairFields(props: PairFields) {
  const { integration, pair, choice, saved, enabled, busy, needsProfile, onChange } = props;
  const { name, kind } = integration;
  const target = `${name} ${kind === "radarr" ? "movies" : "series"}`;
  const available = Boolean(enabled && pair?.pin && pair.state !== "unavailable" && pair.profiles.length);
  const fields = scopeFields(props);

  function select(scope: "ongoing" | "backfill", checked: boolean) {
    const next = { ...fields, [scope]: checked };
    onChange(next.ongoing || next.backfill ? next : undefined);
  }

  return (
    <fieldset className="setup-fields catalog-sync-pair" disabled={busy}>
      <legend>
        <strong>{name}</strong>
      </legend>
      {enabled && !pair ? <p>Connect both {name} instances above, then refresh sync status.</p> : null}
      {pair ? <LastCheck pair={pair} integration={integration} /> : null}
      {enabled && pair && !available && pair.state !== "unavailable" ? (
        <p>Check that companion {name} has a quality profile, then refresh sync status.</p>
      ) : null}
      {available || choice || saved ? (
        <div>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={fields.ongoing}
              disabled={!available && !fields.ongoing && !saved?.ongoing}
              onChange={event => select("ongoing", event.currentTarget.checked)}
            />
            Sync new {target}
          </label>
          <label className="settings-check">
            <input
              type="checkbox"
              checked={fields.backfill}
              disabled={!available && !fields.backfill && !saved?.backfill}
              onChange={event => select("backfill", event.currentTarget.checked)}
            />
            Backfill existing {target}
          </label>
          {choice ? (
            <SyncProfile
              name={name}
              pair={pair}
              choice={choice}
              available={available}
              needsProfile={needsProfile}
              onChange={onChange}
            />
          ) : null}
        </div>
      ) : null}
    </fieldset>
  );
}
