import { useContext, useId, useRef, useState } from "react";
import {
  mediaProviderName,
  type MediaConnectionResult,
  type MediaPathMapping,
  type MediaProvider,
  type SetupDraft,
  type SetupStatus,
} from "@hearalong/shared";
import { useSettingsSave } from "./useSettingsSave.js";
import { usePathFocus } from "./usePathFocus.js";
import { PathPolicy } from "./PathPolicy.js";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

interface EditableMapping {
  id: number;
  embyPath: string;
  containerPath: string;
  alignedAudioGroup: string;
}

function startingMappings(
  options: MediaConnectionResult | null,
  saved: MediaPathMapping[],
): Array<Omit<EditableMapping, "id">> {
  if (saved.length > 0)
    return saved.map(({ embyPath, containerPath, alignedAudioGroup }) => ({
      embyPath,
      containerPath,
      alignedAudioGroup: alignedAudioGroup ?? "",
    }));
  const paths = options?.libraries.flatMap(library => library.paths) ?? [];
  return [...new Set(paths)].map(embyPath => ({ embyPath, containerPath: embyPath, alignedAudioGroup: "" }));
}

export function MediaPathsStep({
  provider,
  options,
  saved,
  override,
  serverId,
  onComplete,
}: {
  provider?: MediaProvider | undefined;
  options: MediaConnectionResult | null;
  saved: MediaPathMapping[];
  override?: SetupDraft["mediaPathsOverride"];
  serverId?: string | undefined;
  onComplete: (status: SetupStatus) => void;
}) {
  const providerName = mediaProviderName(provider);
  const insideHint = useId();
  const [mappings, setMappings] = useState(() =>
    startingMappings(override ? null : options, saved).map((mapping, id) => ({ ...mapping, id })),
  );
  const nextId = useRef(mappings.length);
  const focus = usePathFocus(mappings.length);
  const save = useSettingsSave(
    async () => {
      const result = await setupApi.media(
        mappings.map(({ embyPath, containerPath, alignedAudioGroup }) => ({
          embyPath,
          containerPath,
          alignedAudioGroup,
        })),
        serverId,
      );
      onComplete(result.status);
    },
    !mappings.length || Boolean(override),
  );
  const settings = useContext(SettingsFormContext);

  function update(id: number, key: Exclude<keyof EditableMapping, "id">, value: string) {
    setMappings(current => current.map(mapping => (mapping.id === id ? { ...mapping, [key]: value } : mapping)));
  }

  function remove(id: number) {
    // Move focus before the activated control is removed from the dialog.
    focus.add.current?.focus();
    save.edit();
    setMappings(current => current.filter(mapping => mapping.id !== id));
  }

  return (
    <form {...save.form}>
      <p className="setup-intro">These mappings apply only to this {providerName} server.</p>
      <PathPolicy override={override} />
      {!settings ? <h2>Primary media folders</h2> : null}
      <p className="setup-intro">
        Tell HearAlong where to read the original movies and episodes reported by {providerName}. Both paths point to
        the same files.
      </p>
      <p id={insideHint} className="field-hint">
        Use the path inside HearAlong, such as <code>/media/movies</code>, not the host's path.
      </p>
      <p id={`${insideHint}-prepared`} className="field-hint">
        Only set a subfolder if your preparation worker uses a custom output group. Enter one folder name, such as
        Movies, not the full output path.
      </p>
      <div className="path-mappings">
        {mappings.map((mapping, index) => (
          <fieldset key={mapping.id} disabled={Boolean(override)}>
            <legend>Path mapping {index + 1}</legend>
            <label className="setup-field">
              <span>Path reported by {providerName}</span>
              <input
                ref={index === mappings.length - 1 ? focus.last : undefined}
                value={mapping.embyPath}
                onChange={event => update(mapping.id, "embyPath", event.target.value)}
                required
              />
            </label>
            <label className="setup-field">
              <span>Same folder inside HearAlong</span>
              <input
                value={mapping.containerPath}
                aria-describedby={insideHint}
                onChange={event => update(mapping.id, "containerPath", event.target.value)}
                required
              />
            </label>
            <label className="setup-field">
              <span>Prepared audio subfolder (optional)</span>
              <input
                value={mapping.alignedAudioGroup}
                maxLength={128}
                aria-describedby={`${insideHint}-prepared`}
                onChange={event => update(mapping.id, "alignedAudioGroup", event.target.value)}
              />
            </label>
            <p className="mapping-readability">
              {(() => {
                if (override) return "Deployment path. Files are checked at playback.";
                const verified = saved.find(
                  row => row.embyPath === mapping.embyPath && row.containerPath === mapping.containerPath,
                );
                return verified
                  ? verified.readable
                    ? "Readable when last saved."
                    : "Not readable when last checked."
                  : "Not yet verified.";
              })()}
            </p>
            {!override && mappings.length > 1 ? (
              <button className="setup-text-button" type="button" onClick={() => remove(mapping.id)}>
                Remove mapping {index + 1}
              </button>
            ) : null}
          </fieldset>
        ))}
      </div>
      {!override ? (
        <>
          <button
            ref={focus.add}
            className="setup-secondary"
            type="button"
            onClick={() => {
              const id = nextId.current++;
              save.edit();
              focus.focusNew();
              setMappings(current => [...current, { id, embyPath: "", containerPath: "", alignedAudioGroup: "" }]);
            }}
          >
            Add path mapping
          </button>
          <p className="field-hint">Saving changes affects this server only.</p>
          <StepError message={save.error} />
          <SetupActions
            updatesWorker
            {...save.actions}
            savedMessage={`Media paths saved for this ${providerName} server.`}
            reset={{
              section: "media paths",
              restore: () => {
                const restored = startingMappings(options, saved).map(mapping => ({
                  ...mapping,
                  id: nextId.current++,
                }));
                setMappings(restored);
                save.reset();
              },
            }}
          />
        </>
      ) : null}
    </form>
  );
}
