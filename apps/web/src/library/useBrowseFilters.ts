import { useEffect, useRef, useState } from "react";
import { ALL_BROWSE_LANGUAGES, languageKey, type PlaybackPreferences } from "@hearalong/shared";
import { readDeviceValue, saveDeviceValue } from "../api/deviceStorage.js";
import { mediaServerStorageKey } from "../api/mediaServerUrl.js";
import type { BrowseMemory } from "./useBrowseMemory.js";

const mediaTypes = new Set(["all", "movie", "series"]);
export type FilterControl = "primary" | "companion" | "trackType" | "media" | "search";

function initialFilters(listenerId?: string) {
  const query = new URLSearchParams(
    listenerId
      ? (readDeviceValue(mediaServerStorageKey(`hearalong:browse:${listenerId}`)) ?? "")
      : window.location.search,
  );
  const mediaType = query.get("media") ?? "all";
  const kind = query.get("trackType");
  return {
    primaryLanguage: query.get("primary") || undefined,
    companion: query.get("companion") || undefined,
    trackType: kind === "description" || kind === "standard" || kind === "any" ? kind : undefined,
    mediaType: mediaTypes.has(mediaType) ? mediaType : "all",
    search: query.get("q") ?? "",
  };
}

function saveFilters(
  filters: {
    primaryLanguage: string | undefined;
    companion: string | undefined;
    trackType: string | undefined;
    mediaType: string;
  },
  listenerId?: string,
) {
  const url = new URL(window.location.href);
  const values = [
    ["primary", filters.primaryLanguage, ""],
    ["companion", filters.companion, ""],
    ["trackType", filters.trackType, ""],
    ["media", filters.mediaType, "all"],
  ] as const;
  if (listenerId) {
    const query = new URLSearchParams();
    for (const [name, value, defaultValue] of values) {
      if (value && value !== defaultValue) query.set(name, value);
    }
    saveDeviceValue(mediaServerStorageKey(`hearalong:browse:${listenerId}`), query.toString());
    return;
  }
  url.searchParams.delete("q");
  for (const [name, value, defaultValue] of values) {
    if (!value || value === defaultValue) url.searchParams.delete(name);
    else url.searchParams.set(name, value);
  }
  window.history.replaceState(window.history.state, "", url);
}

export function useBrowseFilters(preferences: PlaybackPreferences, listenerId?: string, memory?: BrowseMemory) {
  const [initial] = useState(() => initialFilters(listenerId));
  const [primaryOverride, setPrimaryLanguage] = useState(initial.primaryLanguage);
  const [companionOverride, setCompanion] = useState(initial.companion);
  const [typeOverride, setTrackType] = useState<string | undefined>(initial.trackType);
  const primaryLanguage = primaryOverride ?? languageKey(preferences.primaryLanguage);
  const companion =
    companionOverride ?? (preferences.companionLanguage ? languageKey(preferences.companionLanguage) : "any");
  const trackType = typeOverride ?? preferences.companionTrackType ?? "any";
  const [mediaType, setMediaType] = useState(initial.mediaType);
  const [search, setSearch] = useState(() => initial.search || memory?.query() || "");
  const [query, setQuery] = useState(search.trim());
  const searchDraft = useRef(search.trim());

  useEffect(() => {
    memory?.saveQuery(search);
    const timer = window.setTimeout(() => setQuery(search.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [search, memory]);

  useEffect(() => {
    saveFilters(
      { primaryLanguage: primaryOverride, companion: companionOverride, trackType: typeOverride, mediaType },
      listenerId,
    );
  }, [companionOverride, typeOverride, listenerId, mediaType, primaryOverride]);

  return {
    primaryLanguage,
    companion,
    trackType,
    mediaType,
    search,
    query,
    searchDraft,
    hasOverrides: Boolean(primaryOverride || companionOverride || typeOverride || mediaType !== "all" || search.trim()),
    choosePrimary: (value: string) => setPrimaryLanguage(value || undefined),
    chooseCompanion: setCompanion,
    chooseTrackType: setTrackType,
    chooseMediaType: setMediaType,
    editSearch(value: string) {
      searchDraft.current = value.trim();
      setSearch(value);
    },
    showAllLanguages() {
      setPrimaryLanguage(ALL_BROWSE_LANGUAGES);
      setCompanion("any");
      setTrackType("any");
    },
    clearFilters() {
      searchDraft.current = "";
      setSearch("");
      setQuery("");
      setPrimaryLanguage(undefined);
      setCompanion(undefined);
      setTrackType(undefined);
      setMediaType("all");
    },
  };
}
