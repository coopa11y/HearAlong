import type {
  CompanionAudioPathMapping,
  AccountRole,
  AudioPreparationStatus,
  AudioPreparationRetryOutcome,
  CompanionAudioSource,
  CompanionAudioSources,
  CompanionSearchStatus,
  ArrConnectionUpdate,
  ArrConnectionTest,
  ArrConnectionTestResult,
  ArrConnectionSettings,
  InventoryMode,
  InventoryOptions,
  InventoryPage,
  EmbyConnectionResult,
  MediaProvider,
  EndingRule,
  EndingRuleSettingsState,
  MediaPathMapping,
  ManagedAccount,
  ListeningHistoryEntry,
  PlaybackPreferences,
  PreparationTrack,
  PlexLinkStart,
  PlexLinkStatus,
  SetupStatus,
  PluginCapability,
  PluginSettings,
} from "@hearalong/shared";
import { hearAlongFetch } from "./request.js";

interface ApiError { error?: string }

export class SetupRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await hearAlongFetch(url, {
    ...init,
    headers,
    cache: "no-store",
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as ApiError | null;
    throw new SetupRequestError(body?.error ?? "HearAlong could not complete this request.", response.status);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

const body = (value: unknown): string => JSON.stringify(value);
const serverTarget = (url: string, server?: string) => server ? `${url}?server=${encodeURIComponent(server)}` : url;

export const setupApi = {
  plugins: (signal?: AbortSignal) => request<PluginSettings>("/api/setup/plugins", signal ? { signal } : undefined),
  setPlugin: (capability: PluginCapability, enabled: boolean) => request<PluginSettings>(
    `/api/setup/plugins/${capability}`, { method: "PUT", body: body({ enabled }) }),
  savePreparationPreferences: (minimumConfidence: number, preparationTrack: PreparationTrack) => request<SetupStatus>(
    "/api/setup/plugins/preparation/settings", { method: "PUT", body: body({ minimumConfidence, preparationTrack }) }),
  arrConnections: (signal?: AbortSignal) => request<ArrConnectionSettings>("/api/setup/arr-connections", signal ? { signal } : undefined),
  testArrConnections: (value: ArrConnectionTest, signal?: AbortSignal) => request<ArrConnectionTestResult>(
    "/api/setup/arr-connections/test", { method: "POST", body: body(value), ...(signal ? { signal } : {}) }),
  saveArrConnections: (value: ArrConnectionUpdate) => request<{revision: string}>(
    "/api/setup/arr-connections", { method: "PUT", body: body(value) }),
  cancelArrConnections: (revision: string) => request<void>(
    `/api/setup/arr-connections/${encodeURIComponent(revision)}`, { method: "DELETE" }),
  companionInventory: (mode: InventoryMode, after = "") => request<InventoryPage>(
    "/api/setup/companion-inventory?" + new URLSearchParams({ mode, after })),
  saveCompanionInventory: (options: InventoryOptions) => request<InventoryOptions>(
    "/api/setup/companion-inventory", { method: "PUT", body: body(options) }),
  companionSearchStatus: () => request<CompanionSearchStatus>("/api/setup/companion-search"),
  requestCompanionSearch: (identity: string) => request<{ queued: boolean }>(
    "/api/setup/companion-search", { method: "POST", body: body({ identity, confirmed: true }) }),
  status: (server?: string) => request<SetupStatus>(serverTarget("/api/setup/status", server)),
  unlock: (code: string) => request<SetupStatus>("/api/setup/unlock", { method: "POST", body: body({ code }) }),
  login: (username: string, password: string, remember = false) => request<void>("/api/setup/login", { method: "POST", body: body({ username, password, remember }) }),
  logout: () => request<void>("/api/auth/logout", { method: "POST" }),
  completePasswordReset: (password: string) => request<void>("/api/account/complete-reset", { method: "POST", body: body({ password }) }),
  signOutOtherDevices: () => request<void>("/api/account/sign-out-others", { method: "POST" }),
  saveAvatar: (png: string) => request<{ version: string }>("/api/account/avatar", { method: "PUT", body: body({ png }) }),
  removeAvatar: () => request<void>("/api/account/avatar", { method: "DELETE" }),
  accounts: () => request<ManagedAccount[]>("/api/admin/accounts"),
  createAccount: (value: { username: string; password: string; role: AccountRole; embyUserId?: string; embyDeviceId?: string; plexLinkChallenge?: string; currentOwnerPassword?: string }) =>
    request<ManagedAccount>("/api/admin/accounts", { method: "POST", body: body(value) }),
  changeAccount: (id: string, value: { enabled?: boolean; password?: string; currentOwnerPassword?: string; currentAdminPassword?: string }) =>
    request<ManagedAccount>(`/api/admin/accounts/${encodeURIComponent(id)}`, { method: "PATCH", body: body(value) }),
  linkListener: (id: string, value: { embyUserId?: string; embyDeviceId?: string; plexLinkChallenge?: string }) =>
    request<ManagedAccount>(`/api/admin/accounts/${encodeURIComponent(id)}/grant`, { method: "PUT", body: body(value) }),
  revokeListenerGrant: (id: string) =>
    request<ManagedAccount>(`/api/admin/accounts/${encodeURIComponent(id)}/grant`, { method: "DELETE" }),
  startPlexLink: (listenerId: string | undefined, signal: AbortSignal) =>
    request<PlexLinkStart>("/api/admin/plex-profile/start", { method: "POST", body: body({ listenerId }), signal }),
  checkPlexLink: (challenge: string, listenerId: string | undefined, signal: AbortSignal) =>
    request<PlexLinkStatus>("/api/admin/plex-profile/check", { method: "POST", body: body({ challenge, listenerId }), signal }),
  listeningHistory: () => request<ListeningHistoryEntry[]>("/api/account/history"),
  recordListening: (sessionId: string, itemId: string) => request<void>("/api/account/history", { method: "POST", body: body({ sessionId, itemId }) }),
  clearListeningHistory: () => request<void>("/api/account/history", { method: "DELETE" }),
  changePassword: (currentPassword: string, password: string) =>
    request<void>("/api/account/password", { method: "POST", body: body({ currentPassword, password }) }),
  security: (ownerName: string, password: string, currentPassword?: string) => request<SetupStatus>("/api/setup/security", {
    method: "POST", body: body({ ownerName, password, currentPassword }),
  }),
  testEmby: (url: string, apiKey: string, provider: MediaProvider = "emby", add = false, server?: string) => request<EmbyConnectionResult>(serverTarget("/api/setup/media-server/test", server), {
    method: "POST", body: body({ url, apiKey, provider, ...(add ? { add } : {}) }),
  }),
  emby: (url: string, apiKey: string, provider: MediaProvider = "emby", add = false, server?: string) => request<{ status: SetupStatus; connection: EmbyConnectionResult }>(serverTarget("/api/setup/media-server", server), {
    method: "POST", body: body({ url, apiKey, provider, ...(add ? { add } : {}) }),
  }),
  options: (server?: string, signal?: AbortSignal) => request<EmbyConnectionResult>(serverTarget("/api/setup/media-server/options", server), signal ? { signal } : undefined),
  removeMediaServer: (server: string, url: string) => request<SetupStatus>(serverTarget("/api/setup/media-server", server),
    { method: "DELETE", body: body({ url }) }),
  access: (userId: string, allowAllDevices: boolean, allowedDevices: string[], server?: string) => request<SetupStatus>(serverTarget("/api/setup/access", server), {
    method: "POST", body: body({ userId, allowAllDevices, allowedDevices }),
  }),
  media: (mappings: Array<Pick<MediaPathMapping, "embyPath" | "containerPath" | "alignedAudioGroup">>, server?: string) => request<{ status: SetupStatus; mappings: MediaPathMapping[] }>(serverTarget("/api/setup/media", server), {
    method: "POST", body: body({ mappings }),
  }),
  saveAudioSources: (value: {
    source: CompanionAudioSource;
    sources?: CompanionAudioSources;
    pathMappings: Array<Pick<CompanionAudioPathMapping, "normalPath" | "companionPath">>;
    processingDevice: "auto" | "cpu" | "cuda";
    minimumConfidence?: number;
    preparationTrack?: PreparationTrack;
  }) => request<SetupStatus>("/api/setup/companion-audio", { method: "POST", body: body(value) }),
  audioPreparationStatus: () => request<AudioPreparationStatus>("/api/setup/companion-audio/status"),
  endingRules: () => request<EndingRuleSettingsState>("/api/setup/companion-audio/endings"),
  saveEndingRule: (id: string, rule: EndingRule | null) => request<void>(`/api/setup/companion-audio/endings/${encodeURIComponent(id)}`, { method: "PUT", body: body({ rule }) }),
  retryAudioPreparation: (id: string) => request<{ queued: boolean; revision: string }>(`/api/setup/companion-audio/issues/${encodeURIComponent(id)}/retry`, { method: "POST" }),
  audioPreparationRetryOutcome: (revision: string) => request<{ outcome: AudioPreparationRetryOutcome | "queued" | "unavailable" }>(
    `/api/setup/companion-audio/retries/${encodeURIComponent(revision)}`),
  playbackPreferences: () => request<PlaybackPreferences>("/api/preferences/playback"),
  updatePreferences: (value: Partial<PlaybackPreferences>) => request<PlaybackPreferences>("/api/preferences/playback", {
    method: "POST", body: body(value),
  }),
  library: (refreshIntervalMinutes: number) => request<SetupStatus>("/api/setup/library", {
    method: "POST", body: body({ refreshIntervalMinutes }),
  }),
  finish: () => request<SetupStatus>("/api/setup/finish", { method: "POST" }),
};
