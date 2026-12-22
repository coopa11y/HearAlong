import { selectedMediaServer } from "../api/mediaServerUrl.js";

const browseKeys = ["primary", "companion", "trackType", "media", "q"];

export type BrowseShareFilters = {
  primaryLanguage: string;
  companion: string;
  trackType: string;
  mediaType: string;
  search: string;
};

export function clearBrowseUrl() {
  const url = new URL(window.location.href);
  if (!browseKeys.some(key => url.searchParams.has(key))) return;
  for (const key of browseKeys) url.searchParams.delete(key);
  window.history.replaceState(window.history.state, "", url);
}

export function browseShareUrl(filters: BrowseShareFilters, includeSearch: boolean) {
  const url = new URL(window.location.origin);
  url.pathname = window.location.pathname;
  const server = selectedMediaServer();
  if (server !== "default" && /^[a-zA-Z0-9_-]{1,80}$/.test(server)) url.searchParams.set("server", server);
  url.searchParams.set("primary", filters.primaryLanguage);
  url.searchParams.set("companion", filters.companion);
  url.searchParams.set("trackType", filters.trackType);
  url.searchParams.set("media", filters.mediaType);
  if (includeSearch && filters.search.trim()) url.searchParams.set("q", filters.search.trim());
  url.hash = "browse";
  return url.href;
}
