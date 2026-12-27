import { useId, useState } from "react";
import type { PreparationTrack, SetupDraft, SetupStatus } from "@hearalong/shared";
import { useSettingsSave } from "./useSettingsSave.js";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";

const defaultTrack = { language: "eng", kind: "description" } as const satisfies PreparationTrack;

export function PreparationPluginSettings({
  initial,
  onComplete,
}: {
  initial: SetupDraft["companionAudio"];
  onComplete: (status: SetupStatus) => void;
}) {
  const ids = useId();
  const [track, setTrack] = useState<PreparationTrack>(initial.preparationTrack ?? defaultTrack);
  const [confidence, setConfidence] = useState(initial.minimumConfidence);
  const save = useSettingsSave(async () => onComplete(await setupApi.savePreparationPreferences(confidence, track)));

  return (
    <form {...save.form}>
      <p>
        This policy applies to future preparations and manual retries across all servers. Ready tracks stay available.
      </p>
      <label className="setup-field">
        <span>Preparation language code</span>
        <input
          value={track.language}
          pattern="[A-Za-z]{3}"
          maxLength={3}
          required
          aria-describedby={`${ids}-language`}
          onChange={event => {
            const language = event.currentTarget.value;
            setTrack(previous => ({ ...previous, language }));
          }}
        />
      </label>
      <p id={`${ids}-language`} className="field-hint">
        Use a three-letter code, such as eng, spa, or fra.{" "}
        <a href="https://www.loc.gov/standards/iso639-2/php/English_list.php" target="_blank" rel="noopener noreferrer">
          Look up three-letter language codes (opens in a new tab)
        </a>
        .
      </p>
      <label className="setup-field">
        <span>Preparation track type</span>
        <select
          value={track.kind}
          onChange={event => {
            const kind = event.currentTarget.value === "standard" ? "standard" : "description";
            setTrack(previous => ({ ...previous, kind }));
          }}
        >
          <option value="description">Audio description</option>
          <option value="standard">Regular audio</option>
        </select>
      </label>
      <label className="setup-field">
        <span>Minimum confidence</span>
        <input
          type="number"
          min="0.7"
          max="1"
          step="0.01"
          required
          value={confidence}
          aria-describedby={`${ids}-confidence`}
          onChange={event => setConfidence(Number(event.currentTarget.value))}
        />
      </label>
      <p id={`${ids}-confidence`} className="field-hint">
        Minimum alignment score, from 0.70 to 1.00. Higher is stricter; the default is 0.90.
      </p>
      <p className="field-hint">
        This worker uses CPU processing. This does not affect your media server’s transcoding settings.
      </p>
      <StepError message={save.error} />
      <SetupActions
        updatesWorker
        primaryLabel="Save preparation settings"
        {...save.actions}
        reset={{
          section: "preparation settings",
          restore: () => {
            setTrack(initial.preparationTrack ?? defaultTrack);
            setConfidence(initial.minimumConfidence);
            save.reset();
          },
        }}
      />
    </form>
  );
}
