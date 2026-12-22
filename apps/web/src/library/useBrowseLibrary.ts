import { useCallback, useRef, useState } from "react";
import type { LibraryResponse, PlaybackPreferences } from "@hearalong/shared";
import { useBrowseFilters, type FilterControl } from "./useBrowseFilters.js";
import { useBrowseCatalog } from "./useBrowseCatalog.js";
import type { BrowseMemory } from "./useBrowseMemory.js";

function resultAnnouncement(result: LibraryResponse): string {
  const { movies, episodes } = result.mediaTypeCounts;
  return `${result.total} ${result.total === 1 ? "title" : "titles"}: ${movies} ${movies === 1 ? "movie" : "movies"} and ${episodes} TV ${episodes === 1 ? "episode" : "episodes"}.`;
}

export function useBrowseLibrary(preferences: PlaybackPreferences, listenerId?: string, memory?: BrowseMemory) {
  const filters = useBrowseFilters(preferences, listenerId, memory);
  const [announcement, setAnnouncement] = useState("");
  const [skipAfter, setSkipAfter] = useState<FilterControl | null>(null);
  const pendingAnnouncement = useRef(false);
  const announceFreshResults = useCallback((result: LibraryResponse) => {
    if (!pendingAnnouncement.current) return;
    pendingAnnouncement.current = false;
    setAnnouncement(resultAnnouncement(result));
  }, []);
  const catalog = useBrowseCatalog(filters, listenerId, announceFreshResults, memory);
  function beginUserUpdate(control: FilterControl) {
    catalog.cancelPage();
    pendingAnnouncement.current = true;
    setSkipAfter(control);
    setAnnouncement("");
  }
  return {
    ...catalog,
    announcement,
    skipAfter,
    primaryLanguage: filters.primaryLanguage,
    companion: filters.companion,
    trackType: filters.trackType,
    mediaType: filters.mediaType,
    search: filters.search,
    hasOverrides: filters.hasOverrides,
    retrySearch() {
      beginUserUpdate("search");
      catalog.reloadResults();
    },
    quietResults() {
      pendingAnnouncement.current = false;
      setAnnouncement("");
    },
    choosePrimaryLanguage(value: string) {
      beginUserUpdate("primary");
      filters.choosePrimary(value);
    },
    chooseCompanion(value: string) {
      beginUserUpdate("companion");
      filters.chooseCompanion(value);
    },
    chooseTrackType(value: string) {
      beginUserUpdate("trackType");
      filters.chooseTrackType(value);
    },
    chooseMediaType(value: string) {
      beginUserUpdate("media");
      filters.chooseMediaType(value);
    },
    editSearch(value: string) {
      beginUserUpdate("search");
      filters.editSearch(value);
    },
    showAllLanguages() {
      beginUserUpdate("primary");
      filters.showAllLanguages();
    },
    clearFilters() {
      beginUserUpdate("search");
      filters.clearFilters();
    },
  };
}
