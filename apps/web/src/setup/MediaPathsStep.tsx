import { useContext, useId, useRef, useState, type FormEvent } from "react";
import { mediaProviderName, type EmbyConnectionResult, type MediaPathMapping, type MediaProvider, type SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

interface EditableMapping {
  id: number;
  embyPath: string;
  containerPath: string;
  alignedAudioGroup: string;
}

function startingMappings(options: EmbyConnectionResult | null, saved: MediaPathMapping[]): Array<Omit<EditableMapping, "id">> {
  if (saved.length > 0) return saved.map(({ embyPath, containerPath, alignedAudioGroup }) => ({
    embyPath, containerPath, alignedAudioGroup: alignedAudioGroup ?? "",
  }));
  const paths = options?.libraries.flatMap((library) => library.paths) ?? [];
  return [...new Set(paths)].map((embyPath) => ({ embyPath, containerPath: embyPath, alignedAudioGroup: "" }));
}

export function MediaPathsStep({ provider, options, saved, serverId, onComplete }: {
  provider?: MediaProvider | undefined;
  options: EmbyConnectionResult | null;
  saved: MediaPathMapping[];
  serverId?: string | undefined;
  onComplete: (status: SetupStatus) => void;
}) {
  const providerName = mediaProviderName(provider);
  const insideHint = useId();
  const [mappings, setMappings] = useState(() => startingMappings(options, saved).map((mapping, id) => ({ ...mapping, id })));
  const nextId = useRef(mappings.length);
  const addMappingButton = useRef<HTMLButtonElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [isSaved, setIsSaved] = useState(false);
  const settings = useContext(SettingsFormContext);

  function update(id: number, key: Exclude<keyof EditableMapping, "id">, value: string) {
    setMappings((current) => current.map((mapping) => mapping.id === id ? { ...mapping, [key]: value } : mapping));
  }

  function remove(id: number) {
    // Move focus before the activated control is removed from the dialog.
    addMappingButton.current?.focus();
    setIsSaved(false);
    setMappings(current => current.filter(mapping => mapping.id !== id));
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || mappings.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await setupApi.media(mappings.map(({ embyPath, containerPath, alignedAudioGroup }) => ({
        embyPath, containerPath, alignedAudioGroup,
      })), serverId);
      setIsSaved(true);
      onComplete(result.status);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Media paths could not be verified.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} onChange={() => setIsSaved(false)}>
      {!settings ? <h2>Primary media folders</h2> : null}
      <p className="setup-intro">Tell HearAlong where to read the original movies and episodes reported by {providerName}. Both paths point to the same files.</p>
      <p id={insideHint} className="field-hint">Use the path inside HearAlong, such as <code>/media/movies</code>, not the host's path.</p>
      <p id={`${insideHint}-prepared`} className="field-hint">Only set a subfolder if your preparation worker uses a custom output group. Enter one folder name, such as Movies, not the full output path.</p>
      <div className="path-mappings">
        {mappings.map((mapping, index) => (
          <fieldset key={mapping.id}><legend>Path mapping {index + 1}</legend>
            <label className="setup-field"><span>Path reported by {providerName}</span><input value={mapping.embyPath} onChange={(event) => update(mapping.id, "embyPath", event.target.value)} required /></label>
            <label className="setup-field"><span>Same folder inside HearAlong</span><input value={mapping.containerPath}
              aria-describedby={insideHint} onChange={(event) => update(mapping.id, "containerPath", event.target.value)} required /></label>
            <label className="setup-field"><span>Prepared audio subfolder (optional)</span><input value={mapping.alignedAudioGroup} maxLength={128}
              aria-describedby={`${insideHint}-prepared`} onChange={(event) => update(mapping.id, "alignedAudioGroup", event.target.value)} /></label>
            <p className="mapping-readability">{(() => {
              const verified = saved.find(row => row.embyPath === mapping.embyPath && row.containerPath === mapping.containerPath);
              return verified ? verified.readable ? "Readable when last saved." : "Not readable when last checked." : "Not yet verified.";
            })()}</p>
            {mappings.length > 1 ? <button className="setup-text-button" type="button" onClick={() => remove(mapping.id)}>Remove mapping</button> : null}
          </fieldset>
        ))}
      </div>
      <button ref={addMappingButton} className="setup-secondary" type="button" onClick={() => {
        const id = nextId.current++;
        setIsSaved(false);
        setMappings((current) => [...current, { id, embyPath: "", containerPath: "", alignedAudioGroup: "" }]);
      }}>Add path mapping</button>
      <StepError message={error} />
      <SetupActions busy={busy} blocked={!mappings.length} saved={isSaved}
        savedMessage={`Media paths saved for this ${providerName} server.`} reset={{ section: "media paths", restore: () => {
          const restored = startingMappings(options, saved).map(mapping => ({ ...mapping, id: nextId.current++ }));
          setMappings(restored); setIsSaved(false); setError(null);
        } }} />
    </form>
  );
}
