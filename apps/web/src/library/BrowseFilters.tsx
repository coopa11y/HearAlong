import type { ReactNode } from "react";
import { ALL_BROWSE_LANGUAGES, type LibraryLanguageOption } from "@hearalong/shared";
import type { FilterControl } from "./useBrowseFilters.js";
import type { useBrowseLibrary } from "./useBrowseLibrary.js";

import type { filterChoices } from "./browseFilterChoices.js";

function LanguageControl({
  primary = false,
  value,
  options,
  onChange,
  children,
}: {
  primary?: boolean;
  value: string;
  options: LibraryLanguageOption[];
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  const id = primary ? "primary-language-filter" : "companion-audio-filter";
  return (
    <div className="filter-control">
      <label htmlFor={id}>
        <span>{primary ? "Primary language" : "Companion language"}</span>
        <select id={id} value={value} onChange={event => onChange(event.target.value)}>
          <option value={primary ? ALL_BROWSE_LANGUAGES : "any"}>Any language</option>
          {options.map(option => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
          {!primary ? <option value="missing">Missing companion audio</option> : null}
        </select>
      </label>
      {children}
    </div>
  );
}

interface BrowseFilterProps {
  browse: ReturnType<typeof useBrowseLibrary>;
  choices: ReturnType<typeof filterChoices>;
  filtersOpen: boolean;
  skipControl: (control: FilterControl) => ReactNode;
  showResults: () => void;
}

export function BrowseFilters({ browse, choices, filtersOpen, skipControl, showResults }: BrowseFilterProps) {
  const {
    library,
    primaryLanguage,
    companion,
    trackType,
    mediaType,
    hasOverrides,
    clearFilters,
    choosePrimaryLanguage,
    chooseCompanion,
    chooseTrackType,
    chooseMediaType,
  } = browse;
  const { primaryOptions, companionOptions } = choices;
  return (
    <div className="browse-filters" id="browse-filters" hidden={!filtersOpen}>
      <p className="browse-filter-help">Filter this view without changing your saved playback preferences.</p>
      <div className="filter-grid">
        <LanguageControl primary value={primaryLanguage} options={primaryOptions} onChange={choosePrimaryLanguage}>
          {skipControl("primary")}
        </LanguageControl>
        <LanguageControl value={companion} options={companionOptions} onChange={chooseCompanion}>
          {skipControl("companion")}
        </LanguageControl>
        <div className="filter-control">
          <label htmlFor="companion-track-type">
            <span>Companion track type</span>
            <select
              id="companion-track-type"
              disabled={companion === "missing"}
              value={trackType}
              onChange={event => chooseTrackType(event.target.value)}
            >
              <option value="any">Any type</option>
              <option value="description">Audio description</option>
              <option value="standard">Not audio description</option>
            </select>
          </label>
          {skipControl("trackType")}
        </div>
        <fieldset>
          <legend>Content type</legend>
          <div className="media-type-options">
            {[{ value: "all", label: "All" }, ...library.contentTypes].map(({ value, label }) => (
              <label key={value}>
                <input
                  className="sr-only"
                  type="radio"
                  name="media-type"
                  value={value}
                  checked={mediaType === value}
                  onChange={() => chooseMediaType(value!)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          {skipControl("media")}
        </fieldset>
      </div>
      <div className="browse-filter-actions">
        <button
          type="button"
          className="refresh-library"
          aria-disabled={!hasOverrides || undefined}
          onClick={() => {
            if (hasOverrides) clearFilters();
          }}
        >
          Use account defaults
        </button>
        <button type="button" className="refresh-library" onClick={showResults}>
          Show results
        </button>
      </div>
    </div>
  );
}
