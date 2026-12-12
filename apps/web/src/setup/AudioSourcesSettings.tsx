import { useContext, useId, useState, type FormEvent } from "react";
import { companionAudioSources, type CompanionAudioSources, type MediaPathMapping, type SetupDraft, type SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

const choices: Array<{ value: keyof CompanionAudioSources; label: string; description: string }> = [
  { value: "embedded", label: "Tracks in my media files", description: "Use alternate tracks already included in your primary media files." },
  { value: "prepared", label: "Tracks prepared by HearAlong", description: "Use companion tracks HearAlong has aligned and verified." },
  { value: "separate", label: "Separate files I manage", description: "Use your own audio files or a separate library you’ve already synchronized." },
];

type AudioDraft = SetupDraft["companionAudio"];
const initialPathPairs = (initial: AudioDraft) => initial.pathMappings.length
  ? initial.pathMappings.map(({ normalPath, companionPath }) => ({ normalPath, companionPath }))
  : [{ normalPath: "", companionPath: "" }];
const initialFileFormat = (initial: AudioDraft) => initial.source === "standalone-audio" ? "standalone-audio" : "separate-library";

export function AudioSourcesSettings({ initial, primaryMappings, onComplete }: {
  initial: AudioDraft;
  primaryMappings: MediaPathMapping[];
  onComplete: (status: SetupStatus) => void;
}) {
  const [sources, setSources] = useState(() => companionAudioSources(initial.source, initial.sources));
  const [fileFormat, setFileFormat] = useState<"standalone-audio" | "separate-library">(
    initialFileFormat(initial));
  const [pathMappings, setPathMappings] = useState(() => initialPathPairs(initial));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const settings = useContext(SettingsFormContext);
  const labels = useId();
  const primaryFolders = [...new Set(primaryMappings.map(row => row.containerPath))];
  function reset() {
    setSources(companionAudioSources(initial.source, initial.sources));
    setFileFormat(initialFileFormat(initial)); setPathMappings(initialPathPairs(initial));
    setSaved(false); setError(null);
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !Object.values(sources).some(Boolean)) return;
    setBusy(true);
    setError(null);
    setSaved(false);
    try {
      const source = sources.separate ? fileFormat : "embedded";
      const next = await setupApi.saveAudioSources({ source, sources,
        pathMappings,
        processingDevice: "cpu" });
      setSaved(true);
      onComplete(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Companion-audio settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} onChange={() => setSaved(false)}>
      {!settings ? <><h2>Companion audio sources</h2><p className="setup-intro">Select one or more places to get companion tracks.</p></> : null}
      <fieldset className="setup-choice-list settings-source-list"><legend className="sr-only">Companion audio sources</legend>
        {choices.map((choice) => <label key={choice.value}><input type="checkbox" checked={sources[choice.value]}
          aria-labelledby={`${labels}-${choice.value}-title`} aria-describedby={`${labels}-${choice.value}-description`}
          onChange={(event) => { const checked = event.currentTarget.checked; setSources(current => ({ ...current, [choice.value]: checked })); }} />
          <span><strong id={`${labels}-${choice.value}-title`}>{choice.label}</strong><small id={`${labels}-${choice.value}-description`}>{choice.description}</small></span></label>)}
      </fieldset>
      {sources.prepared ? <p className="field-hint">
        No storage setup is needed with the default Docker volume. To use another disk or share, see the{" "}
        <a href="/docs/prepared-audio-storage.html" target="_blank" rel="noopener noreferrer">
          prepared audio storage guide (opens in a new tab)</a>.
      </p> : null}
      {sources.separate ? <>
      <label className="setup-field"><span>Separate file format</span>
        <select value={fileFormat} onChange={(event) => setFileFormat(event.currentTarget.value === "standalone-audio" ? "standalone-audio" : "separate-library")}>
          <option value="separate-library">Matching video filenames</option>
          <option value="standalone-audio">Matching audio filenames without the video extension</option>
        </select>
      </label>
      <fieldset className="path-mappings"><legend>Folders for separate files</legend>
        <p id={`${labels}-separate-path-help`}>Use folders inside HearAlong, not paths from Sonarr or Radarr. HearAlong looks for the matching relative file under the companion folder. Choose a primary folder from the selected media server or enter a more specific folder. The most specific match wins.</p>
        <datalist id={`${labels}-primary-folders`}>{primaryFolders.map(folder => <option key={folder} value={folder} />)}</datalist>
        {pathMappings.map((mapping, index) => <fieldset key={index}>
          <legend>Path pair {index + 1}</legend>
          <label className="setup-field"><span>Primary library folder inside HearAlong</span><input value={mapping.normalPath}
            list={`${labels}-primary-folders`} aria-describedby={`${labels}-separate-path-help`}
            onChange={(event) => setPathMappings((current) => current.map((item, position) => position === index ? { ...item, normalPath: event.target.value } : item))} required /></label>
          <label className="setup-field"><span>Matching companion folder inside HearAlong</span><input value={mapping.companionPath}
            aria-describedby={`${labels}-separate-path-help`}
            onChange={(event) => setPathMappings((current) => current.map((item, position) => position === index ? { ...item, companionPath: event.target.value } : item))} required /></label>
          {pathMappings.length > 1 ? <button className="setup-text-button" type="button" onClick={() => { setSaved(false); setPathMappings((current) => current.filter((_, position) => position !== index)); }}>Remove path pair</button> : null}
        </fieldset>)}
        <button className="setup-secondary" type="button" onClick={() => { setSaved(false); setPathMappings((current) => [...current, { normalPath: "", companionPath: "" }]); }}>Add another path pair</button>
      </fieldset></> : null}
      <StepError message={error} />
      <SetupActions primaryLabel="Save audio sources" busy={busy}
        blocked={!Object.values(sources).some(Boolean)} saved={saved} reset={{ section: "audio sources", restore: reset }} />
    </form>
  );
}
