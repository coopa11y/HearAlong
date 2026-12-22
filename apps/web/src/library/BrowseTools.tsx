import { useRef } from "react";
import type { LibraryItem } from "@hearalong/shared";
import { errors } from "../messages.js";
import { BrowseLibrarySummary } from "./BrowseLibrarySummary.js";
import { BrowseSearch } from "./BrowseSearch.js";
import { BrowseFilters } from "./BrowseFilters.js";
import { filterChoices } from "./browseFilterChoices.js";
import type { FilterControl } from "./useBrowseFilters.js";
import type { useBrowseLibrary } from "./useBrowseLibrary.js";

const noSuggestions: readonly LibraryItem[] = [];

function BrowseError({ error, retry }: { error: string | null; retry: () => void }) {
  if (!error) return null;
  return (
    <div className="notice error">
      <p role="alert">
        <strong>{errors.library}</strong> {error}
      </p>
      <button type="button" className="refresh-library" onClick={retry}>
        Retry search
      </button>
    </div>
  );
}

interface BrowseToolsProps {
  browse: ReturnType<typeof useBrowseLibrary>;
  canRefresh: boolean;
  filtersOpen: boolean;
  toggleFilters: () => void;
  setSubmitOrigin: (element: Element | null) => void;
  jumpToTitle: (id: string) => void;
  showResults: () => void;
  focusResultsHeading: () => void;
}

export function BrowseTools({
  browse,
  canRefresh,
  filtersOpen,
  toggleFilters,
  setSubmitOrigin,
  jumpToTitle,
  showResults,
  focusResultsHeading,
}: BrowseToolsProps) {
  const {
    search,
    library,
    loading,
    hasCurrentResults,
    skipAfter,
    editSearch,
    error,
    failedPage,
    retrySearch,
    primaryLanguage,
    companion,
    trackType,
    mediaType,
    reloadResults,
  } = browse;
  const searchRef = useRef<HTMLInputElement>(null);
  const choices = filterChoices(browse);
  const { activeFilters } = choices;
  const filterCount = activeFilters.length;
  const skipControl = (control: FilterControl) =>
    (skipAfter === control || (control === "search" && !skipAfter && Boolean(search.trim()))) &&
    (control !== "search" || hasCurrentResults) ? (
      <button type="button" className="skip-results" onClick={showResults}>
        Skip to results
      </button>
    ) : null;
  return (
    <>
      <div className="library-tools">
        <BrowseSearch
          searchRef={searchRef}
          value={search}
          items={hasCurrentResults && !loading ? library.items : noSuggestions}
          edit={value => {
            setSubmitOrigin(null);
            editSearch(value);
          }}
          submit={showResults}
          jumpToTitle={jumpToTitle}
        >
          {skipControl("search")}
        </BrowseSearch>
        <button
          type="button"
          className="refresh-library"
          aria-expanded={filtersOpen}
          aria-controls="browse-filters"
          onClick={() => toggleFilters()}
        >
          Filters{filterCount ? ` (${filterCount} active)` : ""}
        </button>
      </div>
      <BrowseError
        error={error}
        retry={() => {
          if (failedPage) focusResultsHeading();
          else searchRef.current?.focus();
          retrySearch();
        }}
      />
      <BrowseLibrarySummary
        total={library.total}
        scanning={library.scanning}
        showResults={hasCurrentResults}
        stale={library.availabilityStale}
        verifiedAt={library.lastVerifiedAt}
        error={error}
        canRefresh={canRefresh}
        share={{ primaryLanguage, companion, trackType, mediaType, search }}
        reloadResults={reloadResults}
      />
      {activeFilters.length ? <p className="active-filters">Active filters: {activeFilters.join(" · ")}</p> : null}
      <BrowseFilters
        browse={browse}
        choices={choices}
        filtersOpen={filtersOpen}
        skipControl={skipControl}
        showResults={showResults}
      />
    </>
  );
}
