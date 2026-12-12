import path from "node:path";
import { companionAudioSources, type CompanionAudioSources, type MediaPathMapping, type MediaProvider } from "@hearalong/shared";
import { trustedProxyRanges } from "./proxy-trust.js";
import { mediaServerKey, scopedMediaServer } from "./media-server-scope.js";
import { preparationConfidenceFromEnvironment } from "./preparation-config.js";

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

function pathMappings(value: string | undefined): MediaPathMapping[] {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as Array<{ embyPath?: unknown; containerPath?: unknown; alignedAudioGroup?: unknown }>;
    return parsed.filter((item) => typeof item.embyPath === "string" && typeof item.containerPath === "string")
      .map((item) => ({
        embyPath: String(item.embyPath),
        containerPath: String(item.containerPath),
        ...(typeof item.alignedAudioGroup === "string" && item.alignedAudioGroup.trim()
          ? { alignedAudioGroup: item.alignedAudioGroup.trim() }
          : {}),
        readable: true,
      }));
  } catch {
    return [];
  }
}

function companionPathMappings(value: string | undefined): Array<{ normalPath: string; companionPath: string }> {
  if (!value) return [];
  try {
    const parsed = JSON.parse(value) as Array<{ normalPath?: unknown; companionPath?: unknown }>;
    return parsed.filter((item) => typeof item.normalPath === "string" && typeof item.companionPath === "string")
      .map((item) => ({ normalPath: String(item.normalPath), companionPath: String(item.companionPath) }));
  } catch {
    return [];
  }
}

const persistent: PersistentRuntimeConfig = {
  mediaProvider: "emby",
  mediaServerId: "",
  setupComplete: Boolean(process.env.EMBY_URL && process.env.EMBY_API_KEY && process.env.EMBY_USER_ID),
  embyUrl: process.env.EMBY_URL?.trim().replace(/\/$/, "") ?? "",
  embyApiKey: process.env.EMBY_API_KEY?.trim() ?? "",
  embyUserId: process.env.EMBY_USER_ID?.trim() ?? "",
  allowedPlaybackDevices: null,
  mediaPathMappings: pathMappings(process.env.HEARALONG_MEDIA_PATH_MAPPINGS),
  companionAudioSource: "embedded",
  companionAudioSources: undefined,
  companionAudioPathMappings: companionPathMappings(process.env.HEARALONG_COMPANION_PATH_MAPPINGS),
  alignedAudioRoot: process.env.ALIGNED_AUDIO_ROOT ?? "/mnt/Aligned_Audio",
  preparationMinimumConfidence: preparationConfidenceFromEnvironment(),
};

let revisionClock = 0;
let runtimeRevision = 0;
const scopedRevisions = new Map<string, number>();
export function advanceMediaServerRevision(id: string): void { scopedRevisions.set(id, ++revisionClock); }
export function applyPersistentRuntime(next: Partial<PersistentRuntimeConfig>): void {
  Object.assign(persistent, next);
  runtimeRevision = ++revisionClock;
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
  get mediaProvider() { return scopedMediaServer()?.provider ?? persistent.mediaProvider; },
  get mediaServerId() { return mediaServerKey() ? scopedMediaServer()?.serverId ?? "" : persistent.mediaServerId; },
  get runtimeRevision() { return Math.max(runtimeRevision, scopedRevisions.get(mediaServerKey() ?? "") ?? 0); },
  get embyUrl() { return mediaServerKey() ? scopedMediaServer()?.url ?? "" : persistent.embyUrl; },
  get embyApiKey() { return mediaServerKey() ? scopedMediaServer()?.apiKey ?? "" : persistent.embyApiKey; },
  get embyUserId() { return mediaServerKey() ? scopedMediaServer()?.access.userId ?? "" : persistent.embyUserId; },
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
    const environment = pathMappings(process.env.HEARALONG_MEDIA_PATH_MAPPINGS);
    return environment.length ? environment : persistent.mediaPathMappings;
  },
  get companionPathMappings() {
    const environment = companionPathMappings(process.env.HEARALONG_COMPANION_PATH_MAPPINGS);
    if (environment.length) return environment;
    return persistent.companionAudioPathMappings;
  },
  get companionAudioSource() { return persistent.companionAudioSource; },
  get companionAudioSources() { return companionAudioSources(persistent.companionAudioSource, persistent.companionAudioSources); },
  get alignedAudioRoot() { return process.env.ALIGNED_AUDIO_ROOT ?? persistent.alignedAudioRoot; },
  get preparationMinimumConfidence() { return persistent.preparationMinimumConfidence; },
} as const;
