import { counted, loadedTitles } from "../messages.js";
import { useLayoutEffect, useMemo, useRef } from "react";
import type { ReactNode, Ref } from "react";
import type { LibraryItem, LibraryResponse } from "@hearalong/shared";
import { LibraryCards } from "./LibraryCard.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";
import type { CatalogPage } from "./useBrowseCatalog.js";

function pageMessage(page: CatalogPage | undefined) {
  if (!page) return "";
  if (!page.added) return "No more titles.";
  return loadedTitles(page.added, page.hasMore);
}

function useFinalPageFocus(page: CatalogPage | undefined, updatesPending = false) {
  const heading = useRef<HTMLHeadingElement>(null);
  const handoff = useRef(false);
  useLayoutEffect(() => {
    if (!handoff.current || (!page && !updatesPending)) return;
    handoff.current = false;
    if (document.activeElement !== document.body) return;
    if (updatesPending) {
      document.getElementById("library-show-updates")?.focus();
      return;
    }
    if (!page || page.hasMore) return;
    const cards = heading.current?.parentElement?.querySelectorAll<HTMLElement>("[data-library-item-id]");
    const card = cards && Array.from(cards).find(element => element.dataset.libraryItemId === page.first);
    const target =
      card?.closest("details:not([open])")?.querySelector<HTMLElement>("summary") ??
      card?.querySelector<HTMLElement>("[data-library-title]") ??
      heading.current;
    target?.focus();
  }, [page, updatesPending]);
  return {
    heading,
    handoffOnPage: (value: boolean) => {
      handoff.current = value;
    },
  };
}

function groupTitles(items: LibraryItem[]) {
  const movies: LibraryItem[] = [];
  const ungrouped: LibraryItem[] = [];
  const grouped = new Map<string, { id: string; name: string; seasons: Map<number, LibraryItem[]> }>();
  for (const item of items) {
    if (item.mediaType === "movie") {
      movies.push(item);
      continue;
    }
    if (item.mediaType !== "episode") continue;
    if (!item.seriesId) {
      ungrouped.push(item);
      continue;
    }
    const name = item.seriesName ?? "Other television";
    const id = `series:${item.seriesId}`;
    const group = grouped.get(id) ?? { id, name, seasons: new Map<number, LibraryItem[]>() };
    const { seasons } = group;
    const season = item.seasonNumber ?? 0;
    const seasonItems = seasons.get(season);
    if (seasonItems) seasonItems.push(item);
    else seasons.set(season, [item]);
    grouped.set(id, group);
  }
  const series = [...grouped.values()].toSorted((left, right) => left.name.localeCompare(right.name));
  return { movies, series, ungrouped };
}

export function BrowseResults({
  library,
  loading,
  loadingMore,
  page,
  error,
  showArtwork,
  companionFilter,
  trackType,
  filtered,
  languageFiltered,
  emptyActions,
  resultsRef,
  loadMore,
}: {
  library: LibraryResponse & { updatesPending?: boolean };
  loading: boolean;
  loadingMore: boolean;
  page: CatalogPage | undefined;
  error: string | null;
  showArtwork: boolean;
  companionFilter: string;
  trackType: string;
  filtered: boolean;
  languageFiltered: boolean;
  emptyActions: ReactNode;
  resultsRef: Ref<HTMLElement>;
  loadMore: () => Promise<void>;
}) {
  const { heading, handoffOnPage } = useFinalPageFocus(page, library.updatesPending);
  const cardOptions = { showArtwork, companionFilter, trackType };
  const { movies, series, ungrouped } = useMemo(() => groupTitles(library.items), [library.items]);

  return (
    <>
      <section
        id="library-results"
        className="library-results"
        aria-busy={loading || loadingMore}
        tabIndex={-1}
        ref={resultsRef}
      >
        <h2
          id="library-results-heading"
          className="library-results-heading"
          ref={heading}
          tabIndex={-1}
          aria-describedby="library-results-count"
        >
          Library results
        </h2>
        {loading ? (
          <p className="library-loading">
            <WorkingLabel>{library.items.length ? "Updating results…" : "Loading your library…"}</WorkingLabel>
          </p>
        ) : null}
        {!loading && !error && library.items.length === 0 ? (
          <div className="empty-state">
            <h3>
              {library.scanning
                ? "Scanning your library"
                : filtered || languageFiltered
                  ? "No matching titles"
                  : "No titles available"}
            </h3>
            <p>
              {library.scanning
                ? "Titles will appear as media metadata is imported."
                : languageFiltered
                  ? "Show all languages to widen this view without changing your account preferences."
                  : filtered
                    ? "Try a different search or content type."
                    : "No titles are available for this profile."}
            </p>
            {!library.scanning ? emptyActions : null}
          </div>
        ) : null}
        {movies.length ? (
          <section className="library-section">
            <h3>Movies</h3>
            <LibraryCards items={movies} {...cardOptions} />
          </section>
        ) : null}
        {series.length ? (
          <section className="library-section">
            <h3>Television</h3>
            {series.map(({ id, name, seasons }) => {
              const episodeCount = [...seasons.values()].reduce((total, items) => total + items.length, 0);
              const seasonCount = seasons.size;
              return (
                <details className="series-group" data-series-id={id} key={id}>
                  <summary>
                    <span>{name}</span>
                    <small>
                      {counted(episodeCount, "episode")} · {counted(seasonCount, "season")}
                      {library.hasMore || filtered ? " (loaded matches)" : ""}
                    </small>
                  </summary>
                  {[...seasons]
                    .toSorted(([left], [right]) => left - right)
                    .map(([season, items]) => (
                      <section className="season-group" key={season}>
                        <h4>
                          <span className="sr-only">{name} ·</span> {season ? `Season ${season}` : "Specials"}
                        </h4>
                        <LibraryCards items={items} {...cardOptions} />
                      </section>
                    ))}
                </details>
              );
            })}
          </section>
        ) : null}
        {ungrouped.length ? (
          <section className="library-section">
            <h3>Individual episodes</h3>
            <LibraryCards items={ungrouped} ungrouped {...cardOptions} />
          </section>
        ) : null}
        {library.hasMore ? (
          <PendingButton
            className="load-more"
            pending={loadingMore}
            blocked={loading}
            pendingLabel="Loading more titles…"
            onBlur={() => handoffOnPage(false)}
            onClick={event => {
              handoffOnPage(document.activeElement === event.currentTarget);
              void loadMore();
            }}
          >{`Load more (${library.items.length} of ${library.total})`}</PendingButton>
        ) : null}
      </section>
      <p className="sr-only" role="status" aria-atomic="true">
        {pageMessage(page)}
      </p>
    </>
  );
}
