import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { ALL_BROWSE_LANGUAGES, type AudioPreparationStatus, type PlaybackPreferences } from "@hearalong/shared";
import { AppNavigation } from "../components/AppNavigation.js";
import { ListeningIndicator } from "../components/ListeningIndicator.js";
import { BrowseResults } from "./BrowseResults.js";
import { BrowseTools } from "./BrowseTools.js";
import { useBrowseLibrary } from "./useBrowseLibrary.js";
import { focusLibraryTitle } from "./libraryTitles.js";
import { useBrowseAnchor, type BrowseMemory } from "./useBrowseMemory.js";

function EmptyActions({ widen, reset }: { widen: (() => void) | null; reset: (() => void) | null }) {
  if (!widen && !reset) return null;
  return (
    <div className="library-empty-actions">
      {widen ? (
        <button type="button" className="refresh-library" onClick={widen}>
          Show all languages
        </button>
      ) : null}
      {reset ? (
        <button type="button" className="refresh-library" onClick={reset}>
          Use account defaults
        </button>
      ) : null}
    </div>
  );
}

function useBrowseResultsFocus(browse: ReturnType<typeof useBrowseLibrary>, memory?: BrowseMemory) {
  const { library, queryKey, hasCurrentResults, loading, error, quietResults } = browse;
  const resultsRef = useRef<HTMLElement | null>(null);
  useBrowseAnchor(resultsRef, memory, {
    key: queryKey,
    revision: library.scopeRevision,
    count: library.items.length,
    ready: hasCurrentResults && !loading,
  });
  const submitOrigin = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!submitOrigin.current || loading) return;
    const origin = submitOrigin.current;
    submitOrigin.current = null;
    if (origin !== document.activeElement && document.activeElement !== document.body) return;
    if (error) document.querySelector<HTMLButtonElement>(".browse-shell .notice.error button")?.focus();
    else focusResultsHeading();
  }, [loading, error]);
  const jumpToTitle = useCallback((id: string) => focusLibraryTitle(resultsRef.current, id), []);
  const [filtersOpen, setFiltersOpen] = useState(false);
  function showResults() {
    setFiltersOpen(false);
    quietResults();
    if (loading) submitOrigin.current = document.activeElement;
    else if (error) document.querySelector<HTMLButtonElement>(".browse-shell .notice.error button")?.focus();
    else focusResultsHeading();
  }
  function focusResultsHeading() {
    const heading = resultsRef.current?.querySelector<HTMLElement>("#library-results-heading");
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView?.({ block: "start" });
  }
  return {
    resultsRef,
    setSubmitOrigin: (element: Element | null) => {
      submitOrigin.current = element;
    },
    jumpToTitle,
    filtersOpen,
    toggleFilters: () => setFiltersOpen(open => !open),
    showResults,
    focusResultsHeading,
  };
}

export function BrowsePage({
  listenerId,
  memory,
  onNowPlaying,
  onOpenSettings,
  preparationStatus,
  onRetryPreparation,
  preferences,
}: {
  listenerId?: string | undefined;
  memory?: BrowseMemory;
  onNowPlaying: () => void;
  onOpenSettings: (tab?: "companion-audio") => void;
  preparationStatus?: AudioPreparationStatus | null;
  onRetryPreparation?: (id: string) => Promise<void>;
  preferences: PlaybackPreferences;
}) {
  const browse = useBrowseLibrary(preferences, listenerId, memory);
  const {
    library,
    loading,
    loadingMore,
    page,
    error,
    hasCurrentResults,
    announcement,
    primaryLanguage,
    companion,
    trackType,
    hasOverrides,
    reloadResults,
    loadMore,
    clearFilters,
    showAllLanguages,
  } = browse;
  const focus = useBrowseResultsFocus(browse, memory);
  const { resultsRef, setSubmitOrigin, filtersOpen, focusResultsHeading } = focus;
  const languageFiltered = primaryLanguage !== ALL_BROWSE_LANGUAGES || companion !== "any" || trackType !== "any";
  return (
    <main className="browse-shell">
      <AppNavigation
        current="browse"
        onNavigate={view => {
          if (view === "playback") onNowPlaying();
        }}
        onOpenSettings={onOpenSettings}
        preparationStatus={listenerId ? null : preparationStatus}
        onRetryPreparation={onRetryPreparation}
      />
      <ListeningIndicator />
      <div className="browse-heading">
        <div>
          <h1 id="browse-title" tabIndex={-1} data-product-view-title>
            Browse your library
          </h1>
        </div>
      </div>

      <BrowseTools browse={browse} canRefresh={!listenerId} {...focus} />
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
      {hasCurrentResults && library.updatesPending ? (
        <div className="library-empty-actions">
          <p id="library-update-notice">Library results have changed.</p>
          <button
            type="button"
            className="refresh-library"
            id="library-show-updates"
            aria-describedby="library-update-notice"
            aria-disabled={loading || undefined}
            onClick={() => {
              if (loading) return;
              setSubmitOrigin(document.activeElement);
              reloadResults();
            }}
          >
            Show updates
          </button>
        </div>
      ) : null}
      <BrowseResults
        library={library}
        loading={loading}
        loadingMore={loadingMore}
        page={page}
        error={error}
        showArtwork={!listenerId}
        companionFilter={companion}
        trackType={trackType}
        filtered={hasOverrides || companion !== "any" || trackType !== "any"}
        emptyActions={
          <EmptyActions
            widen={
              languageFiltered
                ? () => {
                    focusResultsHeading();
                    showAllLanguages();
                  }
                : null
            }
            reset={
              hasOverrides && !filtersOpen
                ? () => {
                    focusResultsHeading();
                    clearFilters();
                  }
                : null
            }
          />
        }
        languageFiltered={languageFiltered}
        resultsRef={resultsRef}
        loadMore={loadMore}
      />
    </main>
  );
}
