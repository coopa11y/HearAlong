import type { LibraryResponse, LibraryScanStatus, SetupStatus } from "@hearalong/shared";
import { request, body, SetupRequestError } from "./settingsRequest.js";

async function saveSchedule(refreshIntervalMinutes: number, previous: number) {
  try {
    return await request<SetupStatus>("/api/setup/library", {
      method: "POST",
      headers: { "If-Match": `"library-${previous}"` },
      body: body({ refreshIntervalMinutes }),
    });
  } catch (error) {
    if (!(error instanceof SetupRequestError) || error.code !== "outcome_unknown") throw error;
    const latest = await request<SetupStatus>("/api/setup/status").catch(() => null);
    if (
      latest &&
      latest.account?.role === "admin" &&
      latest.draft.library.refreshIntervalMinutes === refreshIntervalMinutes
    )
      return latest;
    throw error;
  }
}

const scoped = (route: string, server?: string) =>
  server === undefined ? route : `${route}?server=${encodeURIComponent(server)}`;

export const libraryApi = {
  saveSchedule,
  languageOptions: (signal: AbortSignal) =>
    request<Pick<LibraryResponse, "primaryLanguages" | "companionLanguages" | "scanning">>("/api/library?limit=1", {
      signal,
    }),
  browse: (
    filters: {
      primaryLanguage: string;
      companion: string;
      trackType: string;
      mediaType: string;
      search: string;
      offset?: number;
    },
    signal?: AbortSignal,
  ) => {
    const query = new URLSearchParams();
    if (filters.primaryLanguage) query.set("primaryLanguage", filters.primaryLanguage);
    if (filters.companion !== "any") query.set("companion", filters.companion);
    if (filters.trackType !== "any" && filters.companion !== "missing") query.set("trackType", filters.trackType);
    if (filters.mediaType !== "all") query.set("mediaType", filters.mediaType);
    if (filters.search.trim()) query.set("search", filters.search.trim());
    query.set("offset", String(filters.offset ?? 0));
    query.set("limit", "100");
    return request<LibraryResponse>(`/api/library?${query}`, signal ? { signal } : undefined);
  },
  refresh: (server?: string, signal?: AbortSignal) =>
    request<{ status: string }>(scoped("/api/library/refresh", server), {
      method: "POST",
      ...(signal ? { signal } : {}),
    }),
  scanStatus: (signal: AbortSignal, server?: string) =>
    request<LibraryScanStatus>(scoped("/api/library/scan-status", server), { signal }),
};
