import type {
  CompanionSearchStatus,
  SearchScheduleAction,
  SearchScheduleOptions,
  SearchSchedulePage,
} from "@hearalong/shared";
import { request, body } from "./settingsRequest.js";

const searchScheduleUrl = "/api/setup/search-schedule";

export const searchApi = {
  companionSearchStatus: (visible = "") =>
    request<CompanionSearchStatus>(
      "/api/setup/companion-search" + (visible ? "?" + new URLSearchParams({ visible }) : ""),
    ),
  requestCompanionSearch: (identity: string) =>
    request<{ queued: boolean }>("/api/setup/companion-search", {
      method: "POST",
      body: body({ identity, confirmed: true }),
    }),
  searchSchedule: (signal?: AbortSignal) =>
    request<SearchSchedulePage>(searchScheduleUrl, signal ? { signal } : undefined),
  saveSearchSchedule: (revision: string, options: SearchScheduleOptions, approval: string) =>
    request<SearchSchedulePage>(searchScheduleUrl, {
      method: "PUT",
      body: body({ revision, options, ...(options.enabled ? { approval } : {}) }),
    }),
  controlSearchSchedule: (revision: string, action: SearchScheduleAction) =>
    request<SearchSchedulePage>(searchScheduleUrl, { method: "POST", body: body({ revision, action }) }),
};
