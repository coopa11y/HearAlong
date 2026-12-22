import { ALL_BROWSE_LANGUAGES, languageLabel, type LibraryLanguageOption } from "@hearalong/shared";
import type { useBrowseLibrary } from "./useBrowseLibrary.js";

function withCurrent(options: LibraryLanguageOption[], current: string): LibraryLanguageOption[] {
  return !current || options.some(option => option.value === current)
    ? options
    : [{ value: current, label: languageLabel(current) }, ...options];
}

function describeFilters({
  primaryOptions,
  companionOptions,
  primaryLanguage,
  companion,
  trackType,
  mediaType,
  library,
}: Pick<
  ReturnType<typeof useBrowseLibrary>,
  "primaryLanguage" | "companion" | "trackType" | "mediaType" | "library"
> & { primaryOptions: LibraryLanguageOption[]; companionOptions: LibraryLanguageOption[] }) {
  const tvLabel = primaryOptions.find(option => option.value === primaryLanguage)?.label;
  const headphoneLabel = companionOptions.find(option => option.value === companion)?.label;
  return [
    tvLabel ? `TV: ${tvLabel}` : undefined,
    companion === "missing" ? "Missing companion audio" : headphoneLabel ? `Headphones: ${headphoneLabel}` : undefined,
    companion === "missing"
      ? undefined
      : trackType === "description"
        ? "Audio description"
        : trackType === "standard"
          ? "Standard track"
          : undefined,
    mediaType === "all"
      ? undefined
      : (library.contentTypes.find(option => option.value === mediaType)?.label ?? mediaType),
  ].filter(Boolean);
}

export function filterChoices(browse: ReturnType<typeof useBrowseLibrary>) {
  const { library, primaryLanguage, companion, trackType, mediaType } = browse;
  const primaryOptions = withCurrent(
    library.primaryLanguages,
    primaryLanguage === ALL_BROWSE_LANGUAGES ? "" : primaryLanguage,
  );
  const companionOptions = withCurrent(
    library.companionLanguages,
    companion === "any" || companion === "missing" ? "" : companion,
  );
  const activeFilters = describeFilters({
    primaryOptions,
    companionOptions,
    primaryLanguage,
    companion,
    trackType,
    mediaType,
    library,
  });
  return { primaryOptions, companionOptions, activeFilters };
}
