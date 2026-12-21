import { useContext, useId, useRef, useState } from "react";
import { companionAudioSources, type CompanionAudioSources, type MediaPathMapping, type SetupDraft, type SetupStatus } from "@hearalong/shared";
import { useSettingsSave } from "./useSettingsSave.js";
import { usePathFocus } from "./usePathFocus.js";
import { PathPolicy } from "./PathPolicy.js";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

const choices: Array<{ value: keyof CompanionAudioSources; label: string; description: string }> = [
  { value: "embedded", label: "Tracks in my media files", description: "Use alternate tracks already included in your primary media files." },
  { value: "prepared", label: "Tracks prepared by HearAlong", description: "Use companion tracks HearAlong has aligned and verified." },
  { value: "separate", label: "Separate files I manage", description: "Use your own audio files or a separate library you’ve already synchronized." },
];

type AudioDraft = SetupDraft["companionAudio"];
const initialPathPairs = (initial: AudioDraft) => initial.pathMappings.length || initial.pathMappingsOverride
  ? initial.pathMappings.map(({ normalPath, companionPath }, id) => ({ id, normalPath, companionPath }))
  : [{ id: 0, normalPath: "", companionPath: "" }];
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
  const nextId = useRef(pathMappings.length);
  const focus = usePathFocus(pathMappings.length);
  const override = initial.pathMappingsOverride;
  const empty = !Object.values(sources).some(Boolean);
  const save = useSettingsSave(async () => {
    const source = sources.separate ? fileFormat : "embedded";
    onComplete(await setupApi.saveAudioSources({ source, sources,
      ...(override ? {} : { pathMappings: pathMappings.map(({ normalPath, companionPath }) => ({ normalPath, companionPath })) }),
    }));
  }, empty || (sources.separate && override === "invalid"));
  const settings = useContext(SettingsFormContext);
  const labels = useId();
  const primaryFolders = [...new Set(primaryMappings.map(row => row.containerPath))];
  function reset() {
    setSources(companionAudioSources(initial.source, initial.sources));
    setFileFormat(initialFileFormat(initial)); setPathMappings(initialPathPairs(initial));
    save.reset();
  }

  return (
    <form {...save.form}>
      <p className="setup-intro">All servers share these sources and separate-file paths. Folder suggestions come from the selected media server.</p>
      {override === "invalid" && !sources.separate
        ? <p className="field-hint">The deployment mapping is invalid. Separate files cannot be enabled until the operator corrects it.</p>
        : <PathPolicy companion override={override} />}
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
      <fieldset className="path-mappings" disabled={Boolean(override)}><legend>Folders for separate files</legend>
        <p id={`${labels}-separate-path-help`}>Use folders inside HearAlong, not paths from Sonarr or Radarr. HearAlong looks for the matching relative file under the companion folder. Choose a primary folder from the selected media server or enter a more specific folder. The most specific match wins.</p>
        <datalist id={`${labels}-primary-folders`}>{primaryFolders.map(folder => <option key={folder} value={folder} />)}</datalist>
        {pathMappings.map((mapping, index) => <fieldset key={mapping.id}>
          <legend>Path pair {index + 1}</legend>
          <label className="setup-field"><span>Primary library folder inside HearAlong</span><input ref={index === pathMappings.length - 1 ? focus.last : undefined} value={mapping.normalPath}
            list={`${labels}-primary-folders`} aria-describedby={`${labels}-separate-path-help`}
            onChange={(event) => setPathMappings((current) => current.map((item, position) => position === index ? { ...item, normalPath: event.target.value } : item))} required /></label>
          <label className="setup-field"><span>Matching companion folder inside HearAlong</span><input value={mapping.companionPath}
            aria-describedby={`${labels}-separate-path-help`}
            onChange={(event) => setPathMappings((current) => current.map((item, position) => position === index ? { ...item, companionPath: event.target.value } : item))} required /></label>
          {!override && pathMappings.length > 1 ? <button className="setup-text-button" type="button" onClick={() => {
            focus.add.current?.focus();
            save.edit();
            setPathMappings(current => current.filter(item => item.id !== mapping.id));
          }}>Remove path pair {index + 1}</button> : null}
        </fieldset>)}
        {!override ? <button ref={focus.add} className="setup-secondary" type="button" onClick={() => {
          save.edit();
          focus.focusNew();
          const id = nextId.current++;
          setPathMappings(current => [...current, { id, normalPath: "", companionPath: "" }]);
        }}>Add another path pair</button> : null}
      </fieldset></> : null}
      <p className="field-hint">{empty ? "Choose at least one audio source." : "Saving changes applies to all servers."}</p>
      <StepError message={save.error} />
      <SetupActions updatesWorker primaryLabel="Save audio sources" {...save.actions} reset={{ section: "audio sources", restore: reset }} />
    </form>
  );
}
