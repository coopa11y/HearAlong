import type { LibraryResponse, LibraryScanStatus, SetupStatus } from "@hearalong/shared";
import { request as sendSettings, body } from "./settingsRequest.js";
import { hearAlongFetch } from "./request.js";

interface ApiError {
  error?: string;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await hearAlongFetch(url, { ...init, cache: "no-store" });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as ApiError | null;
    throw new Error(body?.error ?? "HearAlong could not load the library.");
  }
  return response.json() as Promise<T>;
}

const scoped = (route: string, server?: string) =>
  server === undefined ? route : `${route}?server=${encodeURIComponent(server)}`;

export const libraryApi = {
  saveSchedule: (refreshIntervalMinutes: number) =>
    sendSettings<SetupStatus>("/api/setup/library", {
      method: "POST",
      body: body({ refreshIntervalMinutes }),
    }),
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
