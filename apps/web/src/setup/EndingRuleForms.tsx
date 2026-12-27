import { useState } from "react";
import type { EndingRule, EndingRuleTitle } from "@hearalong/shared";
import { useSettingsSave } from "./useSettingsSave.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { setupApi } from "../api/setupApi.js";
import { formatEndingTime, parseEndingTime } from "./endingTime.js";

type Mode = EndingRule["mode"] | "inherit";

export function EndingRuleForm({
  title,
  onSaved,
}: {
  title: EndingRuleTitle;
  onSaved: (rule: EndingRule | null) => void;
}) {
  const [mode, setMode] = useState<Mode>(title.rule?.mode ?? "inherit");
  const [percent, setPercent] = useState(title.rule?.mode === "percentage" ? String(title.rule.value) : "92");
  const [time, setTime] = useState(title.rule?.mode === "timestamp" ? formatEndingTime(title.rule.value) : "");
  const save = useSettingsSave(async () => {
    const value = mode === "timestamp" ? parseEndingTime(time) : Number(percent);
    if (mode === "timestamp" && (!Number.isFinite(value) || value <= 0 || value > 43_200)) {
      throw new Error("Enter a valid timestamp, such as 1:42:40.");
    }
    const rule: EndingRule | null = mode === "inherit" ? null : mode === "strict" ? { mode } : { mode, value };
    await setupApi.saveEndingRule(title.id, rule);
    onSaved(rule);
  });

  return (
    <form {...save.form}>
      <label className="setup-field">
        <span>Title ending check</span>
        <select
          value={mode}
          onChange={event => {
            setMode(event.target.value as Mode);
          }}
        >
          <option value="inherit">Use the global default</option>
          <option value="strict">Verify the full runtime</option>
          <option value="timestamp">Allow an unverified ending after a timestamp</option>
          <option value="percentage">Allow an unverified ending after a percentage</option>
        </select>
      </label>
      {mode === "timestamp" ? (
        <>
          <label className="setup-field">
            <span>Earliest ending timestamp</span>
            <input
              value={time}
              onChange={event => setTime(event.target.value)}
              aria-describedby="ending-time-hint"
              required
            />
          </label>
          <small id="ending-time-hint">
            Use minutes and seconds, or hours, minutes, and seconds. Example: 1:42:40.
          </small>
        </>
      ) : null}
      {mode === "percentage" ? (
        <label className="setup-field">
          <span>Earliest ending percentage</span>
          <input
            type="number"
            min="90"
            max="99.9"
            step="0.1"
            value={percent}
            onChange={event => setPercent(event.target.value)}
            required
          />
        </label>
      ) : null}
      <StepError message={save.error} />
      <SetupActions
        {...save.actions}
        primaryLabel="Save ending rule"
        savedMessage="Ending rule saved for this title."
        reset={{
          section: "this title’s ending rule",
          restore: () => {
            setMode(title.rule?.mode ?? "inherit");
            setPercent(title.rule?.mode === "percentage" ? String(title.rule.value) : "92");
            setTime(title.rule?.mode === "timestamp" ? formatEndingTime(title.rule.value) : "");
            save.reset();
          },
        }}
      />
    </form>
  );
}

export function GlobalEndingRuleForm({
  initial,
  onSaved,
}: {
  initial: number | null;
  onSaved: (percentage: number | null) => void;
}) {
  const [enabled, setEnabled] = useState(initial !== null);
  const [percent, setPercent] = useState(String(initial ?? 92));
  const save = useSettingsSave(async () => {
    const value = enabled ? Number(percent) : null;
    await setupApi.saveEndingRule("default", value === null ? null : { mode: "percentage", value });
    onSaved(value);
  });

  return (
    <form {...save.form}>
      <fieldset className="settings-choice">
        <legend>Global default</legend>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={enabled}
            onChange={event => {
              setEnabled(event.target.checked);
            }}
          />
          <span>Allow an unverified ending by default</span>
        </label>
        {enabled ? (
          <label className="setup-field">
            <span>Global ending percentage</span>
            <input
              type="number"
              min="90"
              max="99.9"
              step="0.1"
              value={percent}
              onChange={event => setPercent(event.target.value)}
              required
            />
          </label>
        ) : null}
        <StepError message={save.error} />
        <SetupActions
          {...save.actions}
          primaryLabel="Save global ending rule"
          savedMessage="Global ending rule saved."
          reset={{
            section: "the global ending rule",
            restore: () => {
              setEnabled(initial !== null);
              setPercent(String(initial ?? 92));
              save.reset();
            },
          }}
        />
      </fieldset>
    </form>
  );
}
