import { useCallback, useRef, useState } from "react";
import { ALL_BROWSE_LANGUAGES, languageLabel } from "@hearalong/shared";
import type { AudioPreparationStatus, LibraryItem, LibraryLanguageOption, PlaybackPreferences } from "@hearalong/shared";
import { AppNavigation } from "../components/AppNavigation.js";
import { ListeningIndicator } from "../components/ListeningIndicator.js";
import { BrowseResults } from "./BrowseResults.js";
import { BrowseLibrarySummary } from "./BrowseLibrarySummary.js";
import { useBrowseLibrary } from "./useBrowseLibrary.js";
import type { FilterControl } from "./useBrowseFilters.js";
import { BrowseSearch } from "./BrowseSearch.js";
import { focusLibraryTitle } from "./libraryTitles.js";

const noSuggestions: readonly LibraryItem[] = [];

function withCurrent(options: LibraryLanguageOption[], current: string): LibraryLanguageOption[] {
  return !current || options.some((option) => option.value === current) ? options : [{ value: current, label: languageLabel(current) }, ...options];
}

function EmptyActions({ widen, reset }: { widen: (() => void) | null; reset: (() => void) | null }) {
  if (!widen && !reset) return null;
  return <div className="library-empty-actions">
    {widen ? <button type="button" className="refresh-library" onClick={widen}>Show all languages</button> : null}
    {reset ? <button type="button" className="refresh-library" onClick={reset}>Use account defaults</button> : null}
  </div>;
}

function BrowseError({ error, retry }: { error: string | null; retry: (() => void) | null }) {
  if (!error) return null;
  return <div className="notice error"><p role="alert"><strong>Couldn’t load library results.</strong> {error}</p>
    {retry ? <button type="button" className="refresh-library" onClick={retry}>Retry search</button> : null}
  </div>;
}

export function BrowsePage({ listenerId, joined, reconnecting, onNowPlaying, onOpenSettings, preparationStatus, onRetryPreparation, preferences }: {
  listenerId?: string | undefined;
  joined?: boolean;
  reconnecting?: boolean;
  onNowPlaying: () => void;
  onOpenSettings: (tab?: "companion-audio") => void;
  preparationStatus?: AudioPreparationStatus | null;
  onRetryPreparation?: (id: string) => Promise<void>;
  preferences: PlaybackPreferences;
}) {
  const { library, loading, loadingMore, page, error, retryable, failedPage, retrySearch, hasCurrentResults, announcement, skipAfter, primaryLanguage, companion, trackType, mediaType, search, hasOverrides,
    choosePrimaryLanguage, chooseCompanion, chooseTrackType, chooseMediaType, editSearch, reloadResults, loadMore, clearFilters, showAllLanguages, announceResults } = useBrowseLibrary(preferences, listenerId);
  const resultsRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const jumpToTitle = useCallback((id: string) => focusLibraryTitle(resultsRef.current, id), []);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const primaryOptions = withCurrent(library.primaryLanguages, primaryLanguage === ALL_BROWSE_LANGUAGES ? "" : primaryLanguage);
  const companionOptions = withCurrent(library.companionLanguages, companion === "any" || companion === "missing" ? "" : companion);
  const tvLabel = primaryOptions.find(option => option.value === primaryLanguage)?.label;
  const headphoneLabel = companionOptions.find(option => option.value === companion)?.label;
  const activeFilters = [
    tvLabel ? `TV: ${tvLabel}` : undefined,
    companion === "missing" ? "Missing companion audio" : headphoneLabel ? `Headphones: ${headphoneLabel}` : undefined,
    companion === "missing" ? undefined : trackType === "description" ? "Audio description" : trackType === "standard" ? "Standard track" : undefined,
    mediaType === "all" ? undefined : library.contentTypes.find(option => option.value === mediaType)?.label ?? mediaType,
  ].filter(Boolean);
  const filterCount = activeFilters.length;
  const languageFiltered = primaryLanguage !== ALL_BROWSE_LANGUAGES || companion !== "any" || trackType !== "any";
  const skipControl = (control: FilterControl) => (skipAfter === control || (control === "search" && !skipAfter && Boolean(search.trim()))) &&
    (control !== "search" || hasCurrentResults)
    ? <button type="button" className="skip-results" onClick={() => resultsRef.current?.focus()}>Skip to results</button>
    : null;
  function showResults() {
    setFiltersOpen(false);
    announceResults();
    requestAnimationFrame(focusResultsHeading);
  }
  function focusResultsHeading() { resultsRef.current?.querySelector<HTMLElement>("#library-results-heading")?.focus(); }
  return <main className="browse-shell">
    <AppNavigation current="browse" onNavigate={(view) => { if (view === "playback") onNowPlaying(); }} onOpenSettings={onOpenSettings} preparationStatus={listenerId ? null : preparationStatus} onRetryPreparation={onRetryPreparation} />
    <ListeningIndicator joined={joined} reconnecting={reconnecting} onNowPlaying={onNowPlaying} />
    <section className="browse-heading" aria-labelledby="browse-title">
      <div><h2 id="browse-title" tabIndex={-1} data-product-view-title>Browse your library</h2></div>
    </section>

    <div className="library-tools">
      <BrowseSearch searchRef={searchRef} value={search} items={hasCurrentResults && !loading ? library.items : noSuggestions}
        edit={editSearch} jumpToTitle={jumpToTitle}>{skipControl("search")}</BrowseSearch>
      <button type="button" className="refresh-library" aria-expanded={filtersOpen} aria-controls="browse-filters"
        onClick={() => setFiltersOpen(open => !open)}>Filters{filterCount ? ` (${filterCount} active)` : ""}</button>
    </div>
    {retryable ? <BrowseError error={error} retry={() => {
      if (failedPage) focusResultsHeading(); else searchRef.current?.focus();
      retrySearch();
    }} /> : null}
    <BrowseLibrarySummary total={library.total} scanning={library.scanning} showResults={hasCurrentResults}
      error={error} canRefresh={!listenerId} share={{ primaryLanguage, companion, trackType, mediaType, search }} reloadResults={reloadResults} />
    {activeFilters.length ? <p className="active-filters">Active filters: {activeFilters.join(" · ")}</p> : null}
    <div className="browse-filters" id="browse-filters" hidden={!filtersOpen}>
      <p className="browse-filter-help">Filter this view without changing your saved playback preferences.</p>
      <div className="filter-grid">
        <div className="filter-control"><label htmlFor="primary-language-filter"><span>Primary language</span><select id="primary-language-filter" value={primaryLanguage} onChange={(event) => choosePrimaryLanguage(event.target.value)}>
          <option value={ALL_BROWSE_LANGUAGES}>Any language</option>
          {primaryOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select></label>{skipControl("primary")}
        </div>
        <div className="filter-control"><label htmlFor="companion-audio-filter"><span>Companion language</span><select id="companion-audio-filter" value={companion} onChange={(event) => chooseCompanion(event.target.value)}>
          <option value="any">Any language</option>
          {companionOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          <option value="missing">Missing companion audio</option>
        </select></label>{skipControl("companion")}</div>
        <div className="filter-control"><label htmlFor="companion-track-type"><span>Companion track type</span>
          <select id="companion-track-type" disabled={companion === "missing"} value={trackType}
            onChange={event => chooseTrackType(event.target.value)}>
            <option value="any">Any type</option><option value="description">Audio description</option>
            <option value="standard">Not audio description</option>
          </select>
        </label>{skipControl("trackType")}</div>
        <fieldset><legend>Content type</legend><div className="media-type-options">{[{ value: "all", label: "All" }, ...library.contentTypes].map(({ value, label }) =>
          <label key={value}><input className="sr-only" type="radio" name="media-type" value={value} checked={mediaType === value} onChange={() => chooseMediaType(value!)} /><span>{label}</span></label>)}</div>{skipControl("media")}</fieldset>
      </div>
      <div className="browse-filter-actions">
        <button type="button" className="refresh-library" aria-disabled={!hasOverrides || undefined}
          onClick={() => { if (hasOverrides) clearFilters(); }}>Use account defaults</button>
        <button type="button" className="refresh-library" onClick={showResults}>Show results</button>
      </div>
    </div>

    <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
    {!retryable ? <BrowseError error={error} retry={null} /> : null}
    <BrowseResults library={library} loading={loading} loadingMore={loadingMore} page={page} error={error} showCompanion showArtwork={!listenerId}
      companionFilter={companion} trackType={trackType} filtered={hasOverrides || companion !== "any" || trackType !== "any"}
      emptyActions={<EmptyActions widen={languageFiltered ? () => { focusResultsHeading(); showAllLanguages(); } : null}
        reset={hasOverrides && !filtersOpen ? () => { focusResultsHeading(); clearFilters(); } : null} />}
      languageFiltered={languageFiltered} resultsRef={resultsRef} loadMore={loadMore} />
  </main>;
}
