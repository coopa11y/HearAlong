import { useId, useState } from "react";
import type { CompanionTrackType, NextEpisodeBehavior, PlaybackPreferences } from "@hearalong/shared";
import { useSettingsSave } from "./useSettingsSave.js";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { LanguagePreference } from "./LanguagePreference.js";
import { useLibraryLanguages } from "./useLibraryLanguages.js";

const nextEpisodeOptions: Array<{ value: NextEpisodeBehavior; label: string; detail: string }> = [
  {
    value: "always",
    label: "Always continue",
    detail: "Automatically follow the next item in the primary playback session.",
  },
  {
    value: "ask",
    label: "Ask before continuing",
    detail: "Pause companion audio and ask whether to follow the next item.",
  },
  {
    value: "stop",
    label: "Stop after this item",
    detail: "Disconnect companion audio when the primary player advances.",
  },
];

export function PlaybackSettings({
  initial,
  onSaved,
  discoverLanguages = false,
}: {
  initial: PlaybackPreferences;
  onSaved: (value: PlaybackPreferences) => void;
  discoverLanguages?: boolean;
}) {
  const [behavior, setBehavior] = useState(initial.nextEpisodeBehavior);
  const trackTypeId = useId();
  const [primaryLanguage, setPrimaryLanguage] = useState(initial.primaryLanguage);
  const [companionLanguage, setCompanionLanguage] = useState(initial.companionLanguage ?? "");
  const [companionTrackType, setCompanionTrackType] = useState<CompanionTrackType>(initial.companionTrackType ?? "any");
  const [resetVersion, setResetVersion] = useState(0);
  const languages = useLibraryLanguages(discoverLanguages);
  const save = useSettingsSave(async () => {
    onSaved(
      await setupApi.updatePreferences({
        primaryLanguage: primaryLanguage.trim(),
        companionLanguage: companionLanguage.trim(),
        companionTrackType,
        nextEpisodeBehavior: behavior,
      }),
    );
  });

  return (
    <form {...save.form}>
      <p className="setup-intro">Choose playback defaults for your HearAlong account on every device.</p>
      <LanguagePreference
        key={`primary-${resetVersion}`}
        label="Preferred primary language"
        value={primaryLanguage}
        saved={initial.primaryLanguage}
        indexed={languages.primary}
        onChange={setPrimaryLanguage}
        help="Default primary track language in Browse. This does not change TV audio."
      />
      <LanguagePreference
        key={`companion-${resetVersion}`}
        label="Preferred companion language"
        value={companionLanguage}
        saved={initial.companionLanguage}
        indexed={languages.companion}
        onChange={setCompanionLanguage}
        optional
        help="Default companion language in Browse and when joining headphone audio."
      />
      <div className="setup-field">
        <label htmlFor={trackTypeId}>Preferred companion track type</label>
        <select
          id={trackTypeId}
          aria-describedby={`${trackTypeId}-help`}
          value={companionTrackType}
          onChange={event => setCompanionTrackType(event.target.value as CompanionTrackType)}
        >
          <option value="any">No preference</option>
          <option value="description">Audio description</option>
          <option value="standard">Without audio description</option>
        </select>
        <small id={`${trackTypeId}-help`}>Choose a track type separately from the language.</small>
      </div>
      <fieldset className="settings-choice">
        <legend>When the primary player starts the next item</legend>
        {nextEpisodeOptions.map(option => (
          <label className="settings-check" key={option.value}>
            <input
              type="radio"
              name="next-episode-behavior"
              value={option.value}
              checked={behavior === option.value}
              onChange={() => setBehavior(option.value)}
            />
            <span>
              <strong>{option.label}</strong>
              <small>{option.detail}</small>
            </span>
          </label>
        ))}
      </fieldset>
      <StepError message={save.error} />
      <SetupActions
        primaryLabel="Save playback preferences"
        {...save.actions}
        savedMessage="Playback preferences saved."
        reset={{
          section: "playback preferences",
          restore: () => {
            setPrimaryLanguage(initial.primaryLanguage);
            setCompanionLanguage(initial.companionLanguage ?? "");
            setCompanionTrackType(initial.companionTrackType ?? "any");
            setBehavior(initial.nextEpisodeBehavior);
            setResetVersion(version => version + 1);
            save.reset();
          },
        }}
      />
    </form>
  );
}
