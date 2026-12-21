import type { MediaServerSummary } from "./media-server.js";
import type { CompanionAudioPathMapping, CompanionAudioSource, CompanionAudioSources, PreparationTrack } from "./audio-sources.js";

export { companionAudioSources, isPreparationTrack } from "./audio-sources.js";
export { languageBase, languageKey, languageLabel } from "./languages.js";
export { isDescribedTrack } from "./track-markers.js";
export { default as preparationEngineRevisions } from "./preparation-engine-revisions.json" with { type: "json" };
export * from "./plugins.js";
export type { CompanionAudioPathMapping, CompanionAudioSource, CompanionAudioSources, PreparationTrack } from "./audio-sources.js";

export type PlaybackState = "idle" | "ready" | "unavailable" | "error";
export type { MediaServerSummary } from "./media-server.js";

export { arrConnectionTestStatuses } from "./arr-settings.js";
export type { ArrRole, ArrConnectionInfo, ArrConnectionEdit, ArrConnectionEdits, ArrConnectionSettings, ArrConnectionUpdate,
  ArrConnectionTest, ArrConnectionTestStatus, ArrConnectionTestResult,
  InventoryMode, InventoryOptions, InventoryFinding, InventoryPage,
  CompanionSearchPhase, CompanionSearchStatus } from "./arr-settings.js";

export interface NowPlaying {
  id: string;
  title: string;
  subtitle: string | null;
  seriesName: string | null;
  positionMs: number;
  durationMs: number;
  paused: boolean;
}

export interface CompanionAudio {
  available: boolean;
  reason: string | null;
  streamIndex: number | null;
  streamTitle: string | null;
  streams: AudioStreamOption[];
}

export interface AudioStreamOption {
  index: number;
  label: string;
  language: string | null;
  audioDescription: boolean;
}

export interface TelevisionAudio {
  selectedIndex: number | null;
  streams: AudioStreamOption[];
}

export interface PlaybackSessionOption {
  id: string;
  deviceName: string;
  title: string;
  paused: boolean;
}

export const mediaProviders = ["emby", "jellyfin", "plex"] as const;
export type MediaProvider = typeof mediaProviders[number];

export const mediaProviderName = (provider?: MediaProvider): string => ({ emby: "Emby", jellyfin: "Jellyfin", plex: "Plex" })[provider ?? "emby"];
export const isMediaProvider = (value: unknown): value is MediaProvider => mediaProviders.some(provider => provider === value);

export interface SessionStatus {
  provider?: MediaProvider;
  supportsRemoteControl?: boolean;
  supportsRemoteAudioSelection?: boolean;
  state: PlaybackState;
  sessionId: string | null;
  deviceName: string | null;
  availableSessions: PlaybackSessionOption[];
  nowPlaying: NowPlaying | null;
  televisionAudio: TelevisionAudio;
  companionAudio: CompanionAudio;
  checkedAt: string;
  /** Server-monotonic time since the provider playback position was observed. */
  positionSampleAgeMs?: number;
}

export type NextEpisodeBehavior = "always" | "ask" | "stop";
export type CompanionTrackType = "any" | "description" | "standard";

export interface PlaybackPreferences {
  nextEpisodeBehavior: NextEpisodeBehavior;
  primaryLanguage: string;
  companionLanguage?: string;
  companionTrackType?: CompanionTrackType;
}

export type LibraryMediaType = "movie" | "episode";
/** Browse filter wildcard; never a saved playback language. */
export const ALL_BROWSE_LANGUAGES = "*";
export type CompanionStatus = "ready" | "scanning" | "missing" | "review" | "error";

export interface LibraryAudioTrack {
  index: number;
  label: string;
  language: string | null;
  languageLabel: string;
  audioDescription: boolean;
}

export interface LibraryItem {
  id: string;
  provider: string;
  mediaType: LibraryMediaType;
  title: string;
  seriesName: string | null;
  seriesId?: string | null;
  seasonNumber: number | null;
  episodeNumber: number | null;
  primaryTracks: LibraryAudioTrack[];
  companionTracks: LibraryAudioTrack[];
  companionStatus: CompanionStatus;
}

export interface LibraryLanguageOption {
  value: string;
  label: string;
}

export interface LibraryContentTypeOption {
  value: string;
  label: string;
}

export interface LibraryResponse {
  items: LibraryItem[];
  availabilityStale?: boolean;
  lastVerifiedAt?: string | null;
  scopeRevision?: string;
  total: number;
  mediaTypeCounts: {
    movies: number;
    episodes: number;
  };
  hasMore: boolean;
  primaryLanguage: string;
  contentTypes: LibraryContentTypeOption[];
  primaryLanguages: LibraryLanguageOption[];
  companionLanguages: LibraryLanguageOption[];
  scanning: boolean;
  lastScanAt: string | null;
}

export interface ControlRequest {
  command: "pause" | "unpause";
}

export const setupSteps = ["security", "emby", "access", "media", "companion-audio", "review"] as const;
export type SetupStep = typeof setupSteps[number];

export interface MediaPathMapping {
  embyPath: string;
  containerPath: string;
  alignedAudioGroup?: string;
  readable: boolean;
}


export interface ArrIntegrationSettings {
  enabled: false;
  sourcePolicy: "keep";
  retentionDays: number;
  automaticRepair: false;
  companionCandidateLimit: number;
  replaceUnhealthyPrimary: false;
}

export type PathOverride = "managed" | "invalid";

export interface AudioSourceEdit {
  source: CompanionAudioSource;
  sources?: CompanionAudioSources;
  pathMappings?: Pick<CompanionAudioPathMapping, "normalPath" | "companionPath">[];
}

export interface SetupDraft {
  ownerName: string;
  emby: {
    provider?: MediaProvider;
    serverIdentity?: string;
    url: string;
    serverName: string;
    apiKeyConfigured: boolean;
  };
  access: {
    userId: string;
    userName: string;
    allowAllDevices: boolean;
    allowedDevices: string[];
  };
  mediaPaths: MediaPathMapping[];
  mediaPathsOverride?: PathOverride;
  companionAudio: {
    source: CompanionAudioSource;
    sources?: CompanionAudioSources;
    pathMappings: CompanionAudioPathMapping[];
    pathMappingsOverride?: PathOverride;
    preparationTrack?: PreparationTrack;
    preparedAudioPath?: string;
    processingDevice: "cpu";
    minimumConfidence: number;
  };
  arrIntegration: ArrIntegrationSettings;
  playback: PlaybackPreferences;
  library: {
    refreshIntervalMinutes: number;
  };
}

export interface SetupStatus {
  workerPolicyPending?: boolean;
  passwordResetRequired?: boolean;
  mediaServers?: MediaServerSummary[];
  mode: "setup" | "ready";
  locked: boolean;
  ownerPasswordConfigured: boolean;
  currentStep: SetupStep;
  completedSteps: SetupStep[];
  draft: SetupDraft;
  account?: SignedInAccount;
}

import type { SignedInAccount } from "./accounts.js";
export type { AccountRole, SignedInAccount, ManagedAccount, ListeningHistoryEntry, PlexLinkStart, PlexLinkStatus } from "./accounts.js";

export interface MediaSetupOption {
  id: string;
  name: string;
  shareable?: boolean;
  listenerEligible?: boolean;
}

export interface MediaLibraryOption {
  name: string;
  paths: string[];
}

export interface MediaConnectionResult {
  serverId?: string;
  serverIdentity?: string;
  serverName: string;
  users: MediaSetupOption[];
  devices: MediaSetupOption[];
  libraries: MediaLibraryOption[];
}

export interface AudioPreparationStatus {
  queued?: number;
  heartbeat?: "current" | "stale";
  available: boolean;
  configuredPairs: number;
  ready: number;
  reviewRequired: number;
  errors: number;
  lastCycle: string | null;
  message: string;
  issues: AudioPreparationIssue[];
  retryOutcomes?: Record<string, AudioPreparationRetryOutcome | "queued" | "unavailable">;
}

export type AudioPreparationRetryOutcome = "verified" | "needs-review" | "source-unavailable";

export type EndingRule = { mode: "percentage" | "timestamp"; value: number } | { mode: "strict" };

export interface EndingRuleTitle {
  id: string;
  title: string;
  rule: EndingRule | null;
}

export interface EndingRuleSettingsState {
  defaultPercentage: number | null;
  titles: EndingRuleTitle[];
}

export interface AudioPreparationIssue {
  id: string;
  title: string;
  reason: string;
  attempts: number;
  error: boolean;
  actionPending: boolean;
  lastAttempt?: string;
}
export type { ActivityNotification, ActivitySection, LibraryScanStatus } from "./activity.js";
