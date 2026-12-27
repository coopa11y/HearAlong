import { useId, useState } from "react";
import { languageKey } from "@hearalong/shared";
import { playbackLanguageOptions } from "./playbackLanguages.js";

const customOption = ":custom";

export function LanguagePreference({
  label,
  value,
  saved,
  indexed,
  help,
  optional,
  onChange,
}: {
  label: string;
  value: string;
  saved: string | undefined;
  indexed: readonly string[];
  help: string;
  optional?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [custom, setCustom] = useState(false);
  const options = playbackLanguageOptions(indexed, saved);
  const selected = custom ? customOption : value ? languageKey(value) : "";
  return (
    <div className="setup-field">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        aria-describedby={`${id}-help`}
        value={selected}
        required={!optional}
        onChange={event => {
          const choice = event.target.value;
          setCustom(choice === customOption);
          onChange(choice === customOption ? "" : choice);
        }}
      >
        {optional ? <option value="">No preference</option> : null}
        {options.map(option => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
        <option value={customOption}>Other language code</option>
      </select>
      <small id={`${id}-help`}>{help}</small>
      {custom ? (
        <>
          <label htmlFor={`${id}-code`}>{label} code</label>
          <input
            id={`${id}-code`}
            aria-describedby={`${id}-code-help`}
            required
            maxLength={64}
            autoCapitalize="none"
            spellCheck={false}
            value={value}
            onChange={event => onChange(event.target.value)}
          />
          <small id={`${id}-code-help`}>Enter a language code such as cy or fr-CA.</small>
        </>
      ) : null}
    </div>
  );
}
