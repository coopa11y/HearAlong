import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  companionAudioSources,
  type CompanionAudioSources,
  type MediaPathMapping,
  type MediaProvider,
} from "@hearalong/shared";
import { trustedProxyRanges } from "./proxy-trust.js";
import { mediaServerKey, scopedMediaServer } from "./media-server-scope.js";
import { preparationConfidenceFromEnvironment } from "./preparation-config.js";
import { companionPathsOverride, primaryPathsOverride } from "./path-overrides.js";

interface PersistentRuntimeConfig {
  mediaProvider: MediaProvider;
  mediaServerId: string;
  setupComplete: boolean;
  embyUrl: string;
  embyApiKey: string;
  embyUserId: string;
  allowedPlaybackDevices: ReadonlySet<string> | null;
  mediaPathMappings: MediaPathMapping[];
  companionAudioSource: "embedded" | "separate-library" | "standalone-audio";
  companionAudioSources: CompanionAudioSources | undefined;
  companionAudioPathMappings: Array<{ normalPath: string; companionPath: string }>;
  alignedAudioRoot: string;
  preparationMinimumConfidence: number;
}

const persistent: PersistentRuntimeConfig = {
  mediaProvider: "emby",
  mediaServerId: "",
  setupComplete: Boolean(process.env.EMBY_URL && process.env.EMBY_API_KEY && process.env.EMBY_USER_ID),
  embyUrl: process.env.EMBY_URL?.trim().replace(/\/$/, "") ?? "",
  embyApiKey: process.env.EMBY_API_KEY?.trim() ?? "",
  embyUserId: process.env.EMBY_USER_ID?.trim() ?? "",
  allowedPlaybackDevices: null,
  mediaPathMappings: [],
  companionAudioSource: "embedded",
  companionAudioSources: undefined,
  companionAudioPathMappings: [],
  alignedAudioRoot: process.env.ALIGNED_AUDIO_ROOT ?? "/mnt/Aligned_Audio",
  preparationMinimumConfidence: preparationConfidenceFromEnvironment(),
};

let revisionClock = 0;
let sharedRevision = 0;
const scopedRevisions = new Map<string, number>();
export function advanceMediaServerRevision(id: string): void {
  scopedRevisions.set(id, ++revisionClock);
}

function sharedPolicy(runtime: PersistentRuntimeConfig) {
  const {
    companionAudioSource,
    companionAudioSources,
    companionAudioPathMappings,
    alignedAudioRoot,
    preparationMinimumConfidence,
  } = runtime;
  return {
    companionAudioSource,
    companionAudioSources,
    companionAudioPathMappings,
    alignedAudioRoot,
    preparationMinimumConfidence,
  };
}

export function applyPersistentRuntime(next: Partial<PersistentRuntimeConfig>): void {
  // The default server and installation-wide audio policy share a storage
  // transaction. Snapshot the values so later draft mutations can't mask a change.
  const updated = { ...persistent, ...structuredClone(next) };
  if (isDeepStrictEqual(persistent, updated)) return;
  if (!isDeepStrictEqual(sharedPolicy(persistent), sharedPolicy(updated))) sharedRevision = ++revisionClock;
  else advanceMediaServerRevision("default");
  Object.assign(persistent, updated);
}

export const config = {
  port: Number(process.env.PORT ?? "3000"),
  host: process.env.HOST ?? "127.0.0.1",
  trustProxy: trustedProxyRanges(process.env.TRUST_PROXY),
  webRoot: path.resolve(process.env.WEB_ROOT ?? "/app/web"),
  ffmpegPath: process.env.FFMPEG_PATH ?? "ffmpeg",
  ffprobePath: process.env.FFPROBE_PATH ?? "ffprobe",
  browserAudioRoot: path.resolve(process.env.BROWSER_AUDIO_ROOT ?? "/mnt/Browser_Audio"),
  get setupComplete() {
    const server = scopedMediaServer();
    return mediaServerKey() ? Boolean(server?.access.userId && server.mediaPaths.length) : persistent.setupComplete;
  },
  get mediaProvider() {
    return scopedMediaServer()?.provider ?? persistent.mediaProvider;
  },
  get mediaServerId() {
    return mediaServerKey() ? (scopedMediaServer()?.serverId ?? "") : persistent.mediaServerId;
  },
  get runtimeRevision() {
    return Math.max(sharedRevision, scopedRevisions.get(mediaServerKey() ?? "default") ?? 0);
  },
  get embyUrl() {
    return mediaServerKey() ? (scopedMediaServer()?.url ?? "") : persistent.embyUrl;
  },
  get embyApiKey() {
    return mediaServerKey() ? (scopedMediaServer()?.apiKey ?? "") : persistent.embyApiKey;
  },
  get embyUserId() {
    return mediaServerKey() ? (scopedMediaServer()?.access.userId ?? "") : persistent.embyUserId;
  },
  get playbackDevicePattern() {
    return new RegExp(process.env.PLAYBACK_DEVICE_PATTERN ?? ".*", "i");
  },
  get allowedPlaybackDevices() {
    if (!mediaServerKey()) return persistent.allowedPlaybackDevices;
    const access = scopedMediaServer()?.access;
    return access?.allowAllDevices ? null : new Set(access?.deviceSelectionVersion === 1 ? access.allowedDevices : []);
  },
  get mediaPathMappings() {
    if (mediaServerKey()) return scopedMediaServer()?.mediaPaths ?? [];
    return primaryPathsOverride()?.mappings ?? persistent.mediaPathMappings;
  },
  get companionPathMappings() {
    return companionPathsOverride()?.mappings ?? persistent.companionAudioPathMappings;
  },
  get companionAudioSource() {
    return persistent.companionAudioSource;
  },
  get companionAudioSources() {
    return companionAudioSources(persistent.companionAudioSource, persistent.companionAudioSources);
  },
  get alignedAudioRoot() {
    return process.env.ALIGNED_AUDIO_ROOT ?? persistent.alignedAudioRoot;
  },
  get preparationMinimumConfidence() {
    return persistent.preparationMinimumConfidence;
  },
} as const;
