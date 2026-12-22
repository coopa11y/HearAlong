import type {
  AudioSourceEdit,
  AccountRole,
  AudioPreparationStatus,
  AudioPreparationRetryOutcome,
  CompanionSyncPage,
  CompanionSyncPair,
  CompanionSyncProvider,
  CompanionSyncSaved,
  CompanionSyncUpdate,
  ArrConnectionUpdate,
  ArrConnectionTest,
  ArrConnectionTestResult,
  ArrConnectionSettings,
  InventoryMode,
  InventoryOptions,
  InventoryPage,
  MediaConnectionResult,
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
import { request, body } from "./settingsRequest.js";
export { SetupRequestError } from "./settingsRequest.js";

interface MediaServerSave {
  url: string;
  apiKey: string;
  provider: MediaProvider;
  add?: boolean;
  replacementConfirmation?: string | undefined;
}
const serverTarget = (url: string, server?: string) => (server ? `${url}?server=${encodeURIComponent(server)}` : url);

export const setupApi = {
  plugins: (signal?: AbortSignal) => request<PluginSettings>("/api/setup/plugins", signal ? { signal } : undefined),
  setPlugin: (capability: PluginCapability, enabled: boolean) =>
    request<PluginSettings>(`/api/setup/plugins/${capability}`, { method: "PUT", body: body({ enabled }) }),
  savePreparationPreferences: (minimumConfidence: number, preparationTrack: PreparationTrack) =>
    request<SetupStatus>("/api/setup/plugins/preparation/settings", {
      method: "PUT",
      body: body({ minimumConfidence, preparationTrack }),
    }),
  arrConnections: (signal?: AbortSignal) =>
    request<ArrConnectionSettings>("/api/setup/arr-connections", signal ? { signal } : undefined),
  testArrConnections: (value: ArrConnectionTest, signal?: AbortSignal) =>
    request<ArrConnectionTestResult>("/api/setup/arr-connections/test", {
      method: "POST",
      body: body(value),
      ...(signal ? { signal } : {}),
    }),
  saveArrConnections: (value: ArrConnectionUpdate) =>
    request<{ revision: string }>("/api/setup/arr-connections", { method: "PUT", body: body(value) }),
  cancelArrConnections: (revision: string) =>
    request<void>(`/api/setup/arr-connections/${encodeURIComponent(revision)}`, { method: "DELETE" }),
  companionSync: (signal?: AbortSignal) =>
    request<CompanionSyncPage>("/api/setup/companion-sync", signal ? { signal } : undefined),
  syncIssues: (provider: CompanionSyncProvider, revision: string, offset: number) =>
    request<NonNullable<CompanionSyncPair["issues"]>>(
      `/api/setup/companion-sync/issues?${new URLSearchParams({ provider, revision, offset: String(offset) })}`,
    ),
  saveCompanionSync: (update: CompanionSyncUpdate) =>
    request<CompanionSyncSaved>("/api/setup/companion-sync", { method: "PUT", body: body(update) }),
  companionInventory: (mode?: InventoryMode, after = "") =>
    request<InventoryPage>("/api/setup/companion-inventory?" + new URLSearchParams(mode ? { mode, after } : { after })),
  saveCompanionInventory: (options: InventoryOptions) =>
    request<InventoryOptions>("/api/setup/companion-inventory", { method: "PUT", body: body(options) }),
  status: (server?: string) => request<SetupStatus>(serverTarget("/api/setup/status", server)),
  unlock: (code: string) => request<SetupStatus>("/api/setup/unlock", { method: "POST", body: body({ code }) }),
  login: (username: string, password: string, remember = false) =>
    request<void>("/api/setup/login", { method: "POST", body: body({ username, password, remember }) }),
  logout: () => request<void>("/api/auth/logout", { method: "POST" }),
  completePasswordReset: (password: string) =>
    request<void>("/api/account/complete-reset", { method: "POST", body: body({ password }) }),
  signOutOtherDevices: () => request<void>("/api/account/sign-out-others", { method: "POST" }),
  saveAvatar: (png: string) =>
    request<{ version: string }>("/api/account/avatar", { method: "PUT", body: body({ png }) }),
  removeAvatar: () => request<void>("/api/account/avatar", { method: "DELETE" }),
  accounts: () => request<ManagedAccount[]>("/api/admin/accounts"),
  createAccount: (value: {
    username: string;
    password: string;
    role: AccountRole;
    embyUserId?: string;
    embyDeviceId?: string;
    plexLinkChallenge?: string;
    currentOwnerPassword?: string;
  }) => request<ManagedAccount>("/api/admin/accounts", { method: "POST", body: body(value) }),
  changeAccount: (
    id: string,
    value: { enabled?: boolean; password?: string; currentOwnerPassword?: string; currentAdminPassword?: string },
  ) => request<ManagedAccount>(`/api/admin/accounts/${encodeURIComponent(id)}`, { method: "PATCH", body: body(value) }),
  linkListener: (id: string, value: { embyUserId?: string; embyDeviceId?: string; plexLinkChallenge?: string }) =>
    request<ManagedAccount>(`/api/admin/accounts/${encodeURIComponent(id)}/grant`, {
      method: "PUT",
      body: body(value),
    }),
  revokeListenerGrant: (id: string) =>
    request<ManagedAccount>(`/api/admin/accounts/${encodeURIComponent(id)}/grant`, { method: "DELETE" }),
  startPlexLink: (listenerId: string | undefined, signal: AbortSignal) =>
    request<PlexLinkStart>("/api/admin/plex-profile/start", { method: "POST", body: body({ listenerId }), signal }),
  checkPlexLink: (challenge: string, listenerId: string | undefined, signal: AbortSignal) =>
    request<PlexLinkStatus>("/api/admin/plex-profile/check", {
      method: "POST",
      body: body({ challenge, listenerId }),
      signal,
    }),
  listeningHistory: () => request<ListeningHistoryEntry[]>("/api/account/history"),
  recordListening: (sessionId: string, itemId: string) =>
    request<void>("/api/account/history", { method: "POST", body: body({ sessionId, itemId }) }),
  clearListeningHistory: () => request<void>("/api/account/history", { method: "DELETE" }),
  changePassword: (currentPassword: string, password: string) =>
    request<void>("/api/account/password", { method: "POST", body: body({ currentPassword, password }) }),
  security: (ownerName: string, password: string, currentPassword?: string) =>
    request<SetupStatus>("/api/setup/security", {
      method: "POST",
      body: body({ ownerName, password, currentPassword }),
    }),
  testEmby: (url: string, apiKey: string, provider: MediaProvider = "emby", add = false, server?: string) =>
    request<MediaConnectionResult>(serverTarget("/api/setup/media-server/test", server), {
      method: "POST",
      body: body({ url, apiKey, provider, ...(add ? { add } : {}) }),
    }),
  emby: (value: MediaServerSave, server?: string) =>
    request<{ status: SetupStatus; connection: MediaConnectionResult }>(
      serverTarget("/api/setup/media-server", server),
      {
        method: "POST",
        body: body(value),
      },
    ),
  options: (server?: string, signal?: AbortSignal) =>
    request<MediaConnectionResult>(
      serverTarget("/api/setup/media-server/options", server),
      signal ? { signal } : undefined,
    ),
  removeMediaServer: (server: string, url: string) =>
    request<SetupStatus>(serverTarget("/api/setup/media-server", server), { method: "DELETE", body: body({ url }) }),
  access: (userId: string, allowAllDevices: boolean, allowedDevices: string[], server?: string) =>
    request<SetupStatus>(serverTarget("/api/setup/access", server), {
      method: "POST",
      body: body({ userId, allowAllDevices, allowedDevices }),
    }),
  media: (
    mappings: Array<Pick<MediaPathMapping, "embyPath" | "containerPath" | "alignedAudioGroup">>,
    server?: string,
  ) =>
    request<{ status: SetupStatus; mappings: MediaPathMapping[] }>(serverTarget("/api/setup/media", server), {
      method: "POST",
      body: body({ mappings }),
    }),
  saveAudioSources: (value: AudioSourceEdit) =>
    request<SetupStatus>("/api/setup/companion-audio", { method: "POST", body: body(value) }),
  audioPreparationStatus: (offset = 0, signal?: AbortSignal) =>
    request<AudioPreparationStatus>(
      "/api/setup/companion-audio/status" + (offset ? `?offset=${offset}` : ""),
      signal ? { signal } : undefined,
    ),
  endingRules: (filter = "", offset = 0, signal?: AbortSignal) =>
    request<EndingRuleSettingsState>("/api/setup/companion-audio/endings/search", {
      method: "POST",
      body: body({ filter, offset }),
      ...(signal ? { signal } : {}),
    }),
  saveEndingRule: (id: string, rule: EndingRule | null) =>
    request<void>(`/api/setup/companion-audio/endings/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: body({ rule }),
    }),
  retryAudioPreparation: (id: string) =>
    request<{ queued: boolean; revision: string }>(
      `/api/setup/companion-audio/issues/${encodeURIComponent(id)}/retry`,
      { method: "POST" },
    ),
  audioPreparationRetryOutcome: (revision: string) =>
    request<{ outcome: AudioPreparationRetryOutcome | "queued" | "unavailable" }>(
      `/api/setup/companion-audio/retries/${encodeURIComponent(revision)}`,
    ),
  playbackPreferences: () => request<PlaybackPreferences>("/api/preferences/playback"),
  updatePreferences: (value: Partial<PlaybackPreferences>) =>
    request<PlaybackPreferences>("/api/preferences/playback", {
      method: "POST",
      body: body(value),
    }),
  finish: () => request<SetupStatus>("/api/setup/finish", { method: "POST" }),
};
