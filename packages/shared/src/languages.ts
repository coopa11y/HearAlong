import languageAliases from "./language-aliases.json" with { type: "json" };

const legacyNames: Readonly<Record<string, string>> = {
  english: "en",
  spanish: "es",
  french: "fr",
  german: "de",
  italian: "it",
  portuguese: "pt",
  japanese: "ja",
  chinese: "zh",
  korean: "ko",
};
const displayNames = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
const aliases = new Map<string, string>();
const canonicalAliases: Readonly<Record<string, string>> = languageAliases;

export function languageKey(value: string | null | undefined): string {
  const code = value?.trim().toLowerCase().replaceAll("_", "-");
  if (!code || code.length > 64) return "und";
  const cached = aliases.get(code);
  if (cached !== undefined) return cached;
  let key = "und";
  try {
    const tag = Object.hasOwn(legacyNames, code) ? legacyNames[code]! : code;
    const locale = new Intl.Locale(tag);
    const base = tag.split("-", 1)[0]!;
    const language = Object.hasOwn(canonicalAliases, base) ? canonicalAliases[base]! : base;
    // ICU versions can disagree about the base language alias. Use the shared
    // contract for that part while retaining the locale's script and region.
    key = language + locale.baseName.slice(locale.language.length).toLowerCase();
  } catch {
    // Missing or invalid tags are not assumed to be any language.
  }
  if (aliases.size >= 512) aliases.delete(aliases.keys().next().value!);
  aliases.set(code, key);
  return key;
}

export function languageLabel(value: string | null | undefined): string {
  const key = languageKey(value);
  return key === "und" ? "Unknown language" : (displayNames.of(key) ?? key.toUpperCase());
}

export function languageBase(value: string | null | undefined): string {
  return languageKey(value).split("-", 1)[0]!;
}
