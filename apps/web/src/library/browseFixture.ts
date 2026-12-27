import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { LibraryResponse } from "@hearalong/shared";

export const library: LibraryResponse = {
  total: 3,
  mediaTypeCounts: { movies: 2, episodes: 1 },
  hasMore: false,
  primaryLanguage: "en",
  contentTypes: [
    { value: "movie", label: "Movies" },
    { value: "series", label: "TV shows" },
  ],
  primaryLanguages: [
    { value: "en", label: "English" },
    { value: "es", label: "Spanish" },
  ],
  companionLanguages: [
    { value: "en", label: "English" },
    { value: "es", label: "Spanish" },
  ],
  scanning: false,
  lastScanAt: "2026-11-23T00:00:00.000Z",
  items: [
    {
      id: "emby:movie-ad",
      provider: "emby",
      mediaType: "movie",
      title: "Ready movie",
      seriesName: null,
      seasonNumber: null,
      episodeNumber: null,
      primaryTracks: [
        { index: 1, label: "English EAC3 5.1", language: "en", languageLabel: "English", audioDescription: false },
      ],
      companionTracks: [
        {
          index: 0,
          label: "English Audio Description",
          language: "en",
          languageLabel: "English",
          audioDescription: true,
        },
      ],
      companionStatus: "ready",
    },
    {
      id: "emby:movie-missing",
      provider: "emby",
      mediaType: "movie",
      title: "Missing movie",
      seriesName: null,
      seasonNumber: null,
      episodeNumber: null,
      primaryTracks: [
        { index: 1, label: "English AAC", language: "en", languageLabel: "English", audioDescription: false },
      ],
      companionTracks: [],
      companionStatus: "missing",
    },
    {
      id: "emby:episode-ad",
      provider: "emby",
      mediaType: "episode",
      title: "New Orders",
      seriesId: "lioness",
      seriesName: "Lioness",
      seasonNumber: 3,
      episodeNumber: 1,
      primaryTracks: [
        { index: 1, label: "English EAC3 5.1", language: "en", languageLabel: "English", audioDescription: false },
      ],
      companionTracks: [
        {
          index: 0,
          label: "English Audio Description",
          language: "en",
          languageLabel: "English",
          audioDescription: true,
        },
      ],
      companionStatus: "ready",
    },
  ],
};

export const preferences = { primaryLanguage: "en", nextEpisodeBehavior: "always" } as const;

export function openFilters() {
  fireEvent.click(screen.getByRole("button", { name: /^Filters/ }));
}

export function registerBrowseFixture() {
  beforeEach(() => window.history.replaceState(null, "", "/#browse"));
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
}
