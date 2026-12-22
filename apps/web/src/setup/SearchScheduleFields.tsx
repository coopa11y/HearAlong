import { useId } from "react";
import { searchScheduleLimits, type SearchScheduleOptions, type SearchSchedulePage } from "@hearalong/shared";
import { arrIntegrations } from "./arrConnectionLabels.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";

type Fields = {
  options: SearchScheduleOptions;
  change: (update: Partial<SearchScheduleOptions>) => void;
  locked: boolean;
};

const labels = {
  intervalHours: "Hours between runs",
  moviesPerRun: "Movies per run",
  episodesPerRun: "Episodes per run",
  dailyLimit: "Searches per day, both apps",
  maxDownloads: "Concurrent companion downloads",
  minFreeGB: "Minimum free space (GB)",
  retryDays: "Days before retrying",
  maxAttempts: "Attempts per title",
} as const;

type LimitName = keyof typeof labels;

function Limit({ field, options, change, locked }: Fields & { field: LimitName }) {
  const [min, max] = searchScheduleLimits[field];
  const hint = useId();
  const value = options[field];
  return (
    <label className="setup-field">
      <span id={hint + "-label"}>{labels[field]}</span>
      <input
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        aria-labelledby={hint + "-label"}
        aria-describedby={hint}
        required
        disabled={locked}
        value={Number.isFinite(value) ? value : ""}
        onChange={event => change({ [field]: event.currentTarget.valueAsNumber })}
      />
      <small id={hint} className="field-hint">
        Whole numbers from {min} to {max}.
      </small>
    </label>
  );
}

const hours = Array.from(
  { length: searchScheduleLimits.startHour[1] + 1 },
  (_, hour) => String(hour).padStart(2, "0") + ":00",
);

function RunWindow({ options, change, locked }: Fields) {
  const hint = useId();
  const { startHour, endHour } = options;
  const summary =
    startHour === endHour
      ? "Any time"
      : `${hours[startHour]} to ${hours[endHour]} UTC${endHour < startHour ? " (overnight)" : ""}`;
  return (
    <SettingsDisclosure title="Run window" headingLevel={4} summary={summary}>
      <div className="setup-fields">
        <div className="schedule-grid">
          {(["startHour", "endHour"] as const).map(field => (
            <label key={field} className="setup-field">
              <span>{field === "startHour" ? "Start hour (UTC)" : "End hour (UTC)"}</span>
              <select
                value={options[field]}
                disabled={locked}
                aria-describedby={hint}
                onChange={event => change({ [field]: Number(event.currentTarget.value) })}
              >
                {hours.map((label, hour) => (
                  <option key={hour} value={hour}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <p className="field-hint" id={hint}>
          Use the same hour for any time. An earlier end hour continues into the next day.
        </p>
      </div>
    </SettingsDisclosure>
  );
}

function LimitSection({
  title,
  summary,
  fields,
  hint,
  ...editor
}: Fields & { title: string; summary: string; fields: LimitName[]; hint: string }) {
  const invalid = fields.find(field => {
    const value = editor.options[field];
    const [min, max] = searchScheduleLimits[field];
    return !Number.isInteger(value) || value < min || value > max;
  });
  const problem = invalid
    ? `${labels[invalid]}: enter a whole number from ${searchScheduleLimits[invalid].join(" to ")}.`
    : "";
  return (
    <SettingsDisclosure title={title} headingLevel={4} summary={problem || summary} active={Boolean(invalid)}>
      <div className="setup-fields">
        <div className="schedule-grid">
          {fields.map(field => (
            <Limit key={field} field={field} {...editor} />
          ))}
        </div>
        <p className="field-hint">{hint}</p>
      </div>
    </SettingsDisclosure>
  );
}

function count(value: number, singular: string, plural = singular + "s") {
  return `${value} ${value === 1 ? singular : plural}`;
}

function SearchLimits(editor: Fields) {
  const { options } = editor;
  const fields: LimitName[] = [];
  const caps: string[] = [];
  if (options.radarr) {
    fields.push("moviesPerRun");
    caps.push(count(options.moviesPerRun, "movie"));
  }
  if (options.sonarr) {
    fields.push("episodesPerRun");
    caps.push(count(options.episodesPerRun, "episode"));
  }
  const perRun = caps.length ? `${caps.join(" and ")} per run. ` : "";
  return (
    <LimitSection
      title="Search limits"
      summary={`${perRun}${count(options.dailyLimit, "search", "searches")} per day`}
      fields={[...fields, "dailyLimit"]}
      hint="Both apps share the daily allowance. It resets at midnight UTC."
      {...editor}
    />
  );
}

type ScheduleFields = Fields & { pairs: SearchSchedulePage["pairs"] };

function CompanionApps({ options, change, pairs, locked }: ScheduleFields) {
  const hint = useId();
  return (
    <fieldset className="setup-fields" disabled={locked}>
      <legend>
        <strong>Companion apps</strong>
      </legend>
      <p className="field-hint" id={hint}>
        Choose at least one connected pair. In Read-only companion inventory, enable Monitor ongoing for new titles or
        Backfill for existing titles.
      </p>
      {arrIntegrations.map(({ kind, name }) => (
        <label key={kind} className="settings-check">
          <input
            type="checkbox"
            checked={options[kind]}
            disabled={!pairs[kind] && !options[kind]}
            aria-describedby={hint}
            onChange={event => change({ [kind]: event.currentTarget.checked })}
          />
          <span>
            Companion {name} {kind === "radarr" ? "movies" : "episodes"}
            {!pairs[kind] ? <small>Connect both {name} instances, then refresh the schedule.</small> : null}
          </span>
        </label>
      ))}
      <label className="settings-check">
        <input
          type="checkbox"
          checked={options.backfill}
          onChange={event => change({ backfill: event.currentTarget.checked })}
        />
        Include existing library titles
      </label>
      <label className="settings-check">
        <input
          type="checkbox"
          checked={options.prioritizeNew}
          onChange={event => change({ prioritizeNew: event.currentTarget.checked })}
        />
        Prioritize new titles
      </label>
    </fieldset>
  );
}

export function SearchScheduleFields({ pairs, ...editor }: ScheduleFields) {
  const { options } = editor;
  return (
    <>
      <CompanionApps pairs={pairs} {...editor} />
      <Limit field="intervalHours" {...editor} />
      <RunWindow {...editor} />
      <SearchLimits {...editor} />
      <LimitSection
        title="Download safeguards"
        summary={`${count(options.maxDownloads, "concurrent download")}. At least ${options.minFreeGB} GB free`}
        fields={["maxDownloads", "minFreeGB"]}
        hint="Pending imports count toward the download limit. These safeguards stop new scheduled requests, not existing work or Arr RSS downloads."
        {...editor}
      />
      <LimitSection
        title="Retries"
        summary={
          options.maxAttempts === 1
            ? "One attempt per title. No retries"
            : `Wait ${count(options.retryDays, "day")}. Up to ${count(options.maxAttempts, "attempt")} per title`
        }
        fields={["retryDays", "maxAttempts"]}
        hint="Only confirmed misses are retried. The first attempt counts. Review uncertain requests and failed imports."
        {...editor}
      />
    </>
  );
}
