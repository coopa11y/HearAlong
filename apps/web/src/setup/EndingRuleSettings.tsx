import { useEffect, useState, type FormEvent } from "react";
import type { EndingRule, EndingRuleSettingsState, EndingRuleTitle } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SettingsDialog } from "./SettingsDialog.js";

type Mode = EndingRule["mode"] | "inherit";

function parseEndingTime(input: string): number {
  const match = /^(?:(\d{1,2}):)?(\d{1,2}):([0-5]\d)$/.exec(input.trim());
  if (!match || (match[1] && Number(match[2]) >= 60)) return Number.NaN;
  return Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function formatTime(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part, index) => index === 0 ? String(part) : String(part).padStart(2, "0")).join(":");
}

function EndingRuleForm({ title, onSaved }: { title: EndingRuleTitle; onSaved: (rule: EndingRule | null) => void }) {
  const [mode, setMode] = useState<Mode>(title.rule?.mode ?? "inherit");
  const [percent, setPercent] = useState(title.rule?.mode === "percentage" ? String(title.rule.value) : "92");
  const [time, setTime] = useState(title.rule?.mode === "timestamp" ? formatTime(title.rule.value) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setMessage("");
    setError("");
    const value = mode === "timestamp" ? parseEndingTime(time) : Number(percent);
    if (mode === "timestamp" && (!Number.isFinite(value) || value <= 0 || value > 43_200)) {
      setError("Enter a valid timestamp, such as 1:42:40.");
      return;
    }
    const rule: EndingRule | null = mode === "inherit" ? null : mode === "strict" ? { mode } : { mode, value };
    setBusy(true);
    try {
      await setupApi.saveEndingRule(title.id, rule);
      onSaved(rule);
      setMessage("Ending rule saved for this title.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The ending rule could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={(event) => void save(event)}>
    <label className="setup-field"><span>Title ending check</span>
      <select value={mode} onChange={(event) => { setMode(event.target.value as Mode); setError(""); setMessage(""); }}>
        <option value="inherit">Use the global default</option>
        <option value="strict">Verify the full runtime</option>
        <option value="timestamp">Allow an unverified ending after a timestamp</option>
        <option value="percentage">Allow an unverified ending after a percentage</option>
      </select>
    </label>
    {mode === "timestamp" ? <>
      <label className="setup-field"><span>Earliest ending timestamp</span>
        <input value={time} onChange={(event) => setTime(event.target.value)} aria-describedby="ending-time-hint" required />
      </label>
      <small id="ending-time-hint">Use minutes and seconds, or hours, minutes, and seconds. Example: 1:42:40.</small>
    </> : null}
    {mode === "percentage" ? <label className="setup-field"><span>Earliest ending percentage</span>
      <input type="number" min="90" max="99.9" step="0.1" value={percent} onChange={(event) => setPercent(event.target.value)} required />
    </label> : null}
    <button className="setup-secondary" type="submit" aria-disabled={busy}>Save ending rule</button>
    {error ? <p role="alert">{error}</p> : null}
    {message ? <p role="status">{message}</p> : null}
  </form>;
}

function GlobalEndingRuleForm({ initial, onSaved }: { initial: number | null; onSaved: (percentage: number | null) => void }) {
  const [enabled, setEnabled] = useState(initial !== null);
  const [percent, setPercent] = useState(String(initial ?? 92));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    const value = enabled ? Number(percent) : null;
    try {
      await setupApi.saveEndingRule("default", value === null ? null : { mode: "percentage", value });
      onSaved(value);
      setMessage("Global ending rule saved.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "The global ending rule could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={(event) => void save(event)}>
    <fieldset className="settings-choice">
      <legend>Global default</legend>
      <label className="settings-check">
        <input type="checkbox" checked={enabled} onChange={(event) => { setEnabled(event.target.checked); setMessage(""); }} />
        <span>Allow an unverified ending by default</span>
      </label>
      {enabled ? <label className="setup-field"><span>Global ending percentage</span>
        <input type="number" min="90" max="99.9" step="0.1" value={percent} onChange={(event) => setPercent(event.target.value)} required />
      </label> : null}
      <button className="setup-secondary" type="submit" aria-disabled={busy}>Save global ending rule</button>
      {error ? <p role="alert">{error}</p> : null}
      {message ? <p role="status">{message}</p> : null}
    </fieldset>
  </form>;
}

export function EndingRuleSettings() {
  const [settings, setSettings] = useState<EndingRuleSettingsState | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [message, setMessage] = useState("Loading titles…");
  const [editor, setEditor] = useState<"global" | "title">();
  useEffect(() => {
    let active = true;
    void setupApi.endingRules().then((result) => {
      if (!active) return;
      setSettings(result);
      setSelectedId(result.titles[0]?.id ?? "");
      setMessage("");
    }).catch(() => { if (active) setMessage("Ending rules are currently unavailable."); });
    return () => { active = false; };
  }, []);
  const selected = settings?.titles.find(({ id }) => id === selectedId);

  return <section aria-labelledby="ending-settings-heading">
    <h4 id="ending-settings-heading">Companion ending rules</h4>
    <p className="setup-intro">Allow an unverified credits or post-credit ending on the next preparation. HearAlong keeps verified companion audio and silences only an unmatched tail. Primary playback audio is unchanged.</p>
    {message ? <p role="status">{message}</p> : null}
    {settings ? <>
      <p>Global default: {settings.defaultPercentage === null ? "Standard verification" : `Allow an unverified ending after ${settings.defaultPercentage}%`}.</p>
      <button type="button" className="setup-secondary" onClick={(event) => { event.currentTarget.focus(); setEditor("global"); }}>Edit global ending rule</button>
      {editor === "global" ? <SettingsDialog title="Edit global ending rule" onClose={() => setEditor(undefined)}>
        <GlobalEndingRuleForm initial={settings.defaultPercentage} onSaved={(defaultPercentage) =>
          setSettings((current) => current && { ...current, defaultPercentage })} />
      </SettingsDialog> : null}
      <h4>Per-title overrides</h4>
    </> : null}
    {selected && settings ? <>
      <label className="setup-field"><span>Media title</span>
        <select value={selectedId} onChange={(event) => setSelectedId(event.target.value)}>
          {settings.titles.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
        </select>
      </label>
      <p>Inherited default: {settings.defaultPercentage === null ? "Verify the full runtime" : `Allow an unverified ending after ${settings.defaultPercentage}%`}.</p>
      <p>Title override: {selected.rule?.mode === "timestamp" ? `Allow after ${formatTime(selected.rule.value)}`
        : selected.rule?.mode === "percentage" ? `Allow after ${selected.rule.value}%`
        : selected.rule?.mode === "strict" ? "Verify the full runtime" : "Use the global default"}.</p>
      <button type="button" className="setup-secondary" onClick={(event) => { event.currentTarget.focus(); setEditor("title"); }}>Edit title ending rule</button>
      {editor === "title" ? <SettingsDialog title={`Edit ending rule for ${selected.title}`} onClose={() => setEditor(undefined)}>
        <EndingRuleForm key={selected.id} title={selected} onSaved={(rule) => setSettings((current) =>
          current && { ...current, titles: current.titles.map((title) => title.id === selected.id ? { ...title, rule } : title) })} />
      </SettingsDialog> : null}
    </> : settings ? <p>No titles have been prepared, flagged for review, or given an override yet.</p> : null}
  </section>;
}
