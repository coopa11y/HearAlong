import { languageKey, languageLabel } from "@hearalong/shared";

const common = ["en", "es", "fr", "de", "it", "pt", "ar", "hi", "ja", "ko", "zh", "ru"];

export function playbackLanguageOptions(indexed: readonly string[], saved?: string) {
  const keys = new Set([...common, ...indexed, saved].map(languageKey));
  keys.delete("und");
  return [...keys]
    .map(value => ({ value, label: languageLabel(value) }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}
