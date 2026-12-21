import type {
  MediaConnectionResult,
  MediaPathMapping,
  SetupStatus,
  SetupStep,
} from "@hearalong/shared";
import { randomBytes } from "node:crypto";
import { isMediaProvider, setupSteps } from "@hearalong/shared";
import { hashAccountPassword } from "./crypto.js";
import { inspectEmby, normalizeEmbyUrl } from "./emby-setup.js";
import type { SetupStore } from "./store.js";
import { defaultPreferences } from "./account-playback-store.js";
import { readableDirectory } from "./media-directories.js";
import { parseAudioSourceConfig } from "./audio-source-config.js";
import { scopedMediaServer } from "../media-server-scope.js";
import { config } from "../config.js";
import { checkPrimaryMediaServer, mediaServerSummaries, updateScopedMediaServer } from "./media-servers.js";
import { mediaServerIdentity, verifiedServerIdentity } from "./provider-identity.js";
import { companionPathsOverride, outputGroup, primaryPathsOverride } from "../path-overrides.js";
import { deviceAllowed } from "../playback-devices.js";
import { queueMediaServerRemoval } from "./media-server-removal.js";

function assertText(value: unknown, label: string, minimum = 1): string {
  if (typeof value !== "string" || value.trim().length < minimum) throw new Error(`${label} is required.`);
  return value.trim();
}

export class SetupService {
  constructor(private readonly store: SetupStore) {}

  status(locked: boolean): SetupStatus {
    const value = this.store.configuration;
    const scoped = scopedMediaServer();
    const mode = scoped || value.setup.completed ? "ready" : "setup";
    if (locked) {
      return {
        mode,
        locked: true,
        ownerPasswordConfigured: Boolean(this.store.secrets.ownerPasswordHash),
        currentStep: value.setup.currentStep,
        completedSteps: [],
        draft: {
          ownerName: "",
          emby: { url: "", serverName: "", apiKeyConfigured: false },
          access: { userId: "", userName: "", allowAllDevices: false, allowedDevices: [] },
          mediaPaths: [],
          companionAudio: { source: "embedded", pathMappings: [], processingDevice: "cpu", minimumConfidence: 0.9 },
          arrIntegration: {
            enabled: false,
            sourcePolicy: "keep",
            retentionDays: 7,
            automaticRepair: false,
            companionCandidateLimit: 3,
            replaceUnhealthyPrimary: false,
          },
          playback: { nextEpisodeBehavior: "always", primaryLanguage: "eng" },
          library: { refreshIntervalMinutes: 360 },
        },
      };
    }
    const access = scoped?.access ?? value.access;
    const mediaOverride = scoped ? undefined : primaryPathsOverride();
    const audioOverride = companionPathsOverride();
    const completedSteps = setupSteps.filter(step => step === "media" && mediaOverride
      ? mediaOverride.status === "managed" : value.setup.completedSteps.includes(step));
    const { url, serverName, provider } = scoped ?? value.emby;
    return {
      mode,
      locked,
      ownerPasswordConfigured: Boolean(this.store.secrets.ownerPasswordHash),
      currentStep: value.setup.currentStep,
      completedSteps,
      workerPolicyPending: this.store.workerPolicyPending,
      mediaServers: mediaServerSummaries(this.store),
      draft: {
        ownerName: value.owner.name,
        emby: { url, serverName, ...(provider ? { provider } : {}), apiKeyConfigured: Boolean(scoped?.apiKey ?? this.store.secrets.embyApiKey),
          ...(url ? { serverIdentity: mediaServerIdentity(scoped ?? value.emby) } : {}) },
        access: { ...access, allowedDevices: access.deviceSelectionVersion === 1 ? [...access.allowedDevices] : [] },
        mediaPaths: structuredClone(mediaOverride?.mappings ?? scoped?.mediaPaths ?? value.mediaPaths),
        ...(mediaOverride ? { mediaPathsOverride: mediaOverride.status } : {}),
        companionAudio: { ...value.companionAudio, processingDevice: "cpu", preparedAudioPath: config.alignedAudioRoot,
          pathMappings: structuredClone(audioOverride?.mappings ?? value.companionAudio.pathMappings),
          ...(audioOverride ? { pathMappingsOverride: audioOverride.status } : {}) },
        arrIntegration: { ...value.arrIntegration, enabled: false, automaticRepair: false, sourcePolicy: "keep", replaceUnhealthyPrimary: false },
        playback: { ...defaultPreferences },
        library: { ...value.library },
      },
    };
  }

  async security(ownerName: unknown, password: unknown, guard = () => {}): Promise<void> {
    const name = assertText(ownerName, "Owner name", 2);
    if (name.length > 128) throw new Error("Owner name must use at most 128 characters.");
    if (typeof password !== "string" || password.trim().length < 12 || password.length > 1024) {
      throw new Error("Password must be between 12 and 1024 characters.");
    }
    const secret = password;
    const digest = await hashAccountPassword(secret);
    await this.complete("security", "emby", ({ configuration, secrets }) => {
      configuration.owner.name = name;
      secrets.ownerPasswordSalt = digest.salt;
      secrets.ownerPasswordHash = digest.hash;
      secrets.ownerSessionSigningKey = randomBytes(32).toString("base64url");
      secrets.setupCodeHash = "";
      secrets.setupCodeSalt = "";
      delete secrets.setupCodeExpiresAt;
    }, guard);
    await this.store.clearClaimFile();
  }

  private connectionInput(url: unknown, apiKey: unknown, requested?: unknown, add = false) {
    const scoped = scopedMediaServer();
    const current = scoped ?? this.store.configuration.emby;
    const provider = requested ?? current.provider ?? "emby";
    if (!isMediaProvider(provider)) throw new Error("Choose Emby, Jellyfin, or Plex.");
    const address = normalizeEmbyUrl(assertText(url, "Media server URL"));
    const sourceChanged = provider !== (current.provider ?? "emby") || address !== current.url;
    const savedKey = add || sourceChanged ? "" : scoped?.apiKey ?? this.store.secrets.embyApiKey;
    const supplied = typeof apiKey === "string" && apiKey.length <= 4096 ? apiKey.trim() : "";
    const key = supplied || assertText(savedKey, "API key");
    return { provider, address, key, sourceChanged, supplied } as const;
  }

  async testEmby(url: unknown, apiKey: unknown, requested?: unknown, add = false): Promise<MediaConnectionResult> {
    const { provider, address, key, supplied } = this.connectionInput(url, apiKey, requested, add);
    const current = scopedMediaServer() ?? this.store.configuration.emby;
    const connection = await inspectEmby(address, key, provider);
    const serverId = verifiedServerIdentity(connection.serverId, add ? undefined : current.serverId, Boolean(supplied));
    return { ...connection, serverIdentity: mediaServerIdentity({ provider, serverId, url: address }) };
  }

  async emby(url: unknown, apiKey: unknown, requested?: unknown, guard = () => {}): Promise<MediaConnectionResult> {
    const { provider, address, key, sourceChanged, supplied } = this.connectionInput(url, apiKey, requested);
    const result = await inspectEmby(address, key, provider);
    const previousId = this.store.configuration.emby.serverId;
    const serverId = verifiedServerIdentity(result.serverId, previousId, Boolean(supplied));
    guard();
    checkPrimaryMediaServer(this.store.configuration, provider, address, serverId);
    const switched = sourceChanged || previousId !== serverId;
    await this.complete("emby", "access", ({ configuration, secrets }) => {
      checkPrimaryMediaServer(configuration, provider, address, serverId);
      if (switched) {
        if (configuration.emby.url) queueMediaServerRemoval(configuration, "default", configuration.emby, true);
        configuration.access = { userId: "", userName: "", allowAllDevices: true, allowedDevices: [] };
        configuration.mediaPaths = [];
        configuration.setup.completed = false;
        configuration.setup.completedSteps = configuration.setup.completedSteps.filter((step) => !["access", "media", "review"].includes(step));
      }
      configuration.emby = { url: address, serverName: result.serverName, provider, serverId };
      secrets.embyApiKey = key;
    }, guard);
    if (switched) await this.store.reconcileWorkerPolicy();
    return result;
  }

  async embyOptions(): Promise<MediaConnectionResult> {
    const scoped = scopedMediaServer();
    const { url, provider, serverId } = scoped ?? this.store.configuration.emby;
    const options = await inspectEmby(url, scoped?.apiKey ?? this.store.secrets.embyApiKey, provider);
    verifiedServerIdentity(options.serverId, serverId, false);
    return { ...options, devices: options.devices.map(device => ({
      ...device, listenerEligible: device.shareable === true && device.listenerEligible !== false && deviceAllowed(device.id),
    })) };
  }

  async access(body: Record<string, unknown>, guard = () => {}): Promise<void> {
    const options = await this.embyOptions();
    const userId = assertText(body.userId, "Media server profile");
    const user = options.users.find((candidate) => candidate.id === userId);
    if (!user) throw new Error("Select an available media server profile.");
    if (typeof body.allowAllDevices !== "boolean") throw new Error("Choose whether all playback devices are allowed.");
    const allowAllDevices = body.allowAllDevices;
    const requested = Array.isArray(body.allowedDevices) ? body.allowedDevices.filter((item): item is string => typeof item === "string") : [];
    const stableIds = new Set(options.devices.filter((item) => item.shareable === true && requested.includes(item.id)).map((item) => item.id));
    if (!allowAllDevices && requested.some((id) => !stableIds.has(id))) throw new Error("A selected device no longer reports a stable ID. Reload the list and choose again.");
    const access = { userId, userName: user.name, allowAllDevices,
      allowedDevices: allowAllDevices ? [] : [...stableIds], deviceSelectionVersion: 1 as const };
    if (scopedMediaServer()) return updateScopedMediaServer(this.store, guard, server => { server.access = access; });
    await this.complete("access", "media", ({ configuration }) => {
      configuration.access = access;
    }, guard);
  }

  async mediaPaths(value: unknown, guard = () => {}): Promise<MediaPathMapping[]> {
    if (!scopedMediaServer() && primaryPathsOverride()) throw new Error("Media paths are managed by HEARALONG_MEDIA_PATH_MAPPINGS.");
    if (!Array.isArray(value) || value.length === 0 || value.length > 128) throw new Error("Provide between 1 and 128 media path mappings.");
    const savedMappings = scopedMediaServer()?.mediaPaths ?? this.store.configuration.mediaPaths;
    const savedGroups = new Map(savedMappings.map(mapping => [mapping.embyPath, mapping.alignedAudioGroup]));
    const mappings: MediaPathMapping[] = [];
    for (const item of value) {
      if (!item || typeof item !== "object") throw new Error("A media path mapping is invalid.");
      const row = item as Record<string, unknown>;
      const embyPath = assertText(row.embyPath, "Media server path");
      const containerPath = assertText(row.containerPath, "HearAlong path");
      const alignedAudioGroup = outputGroup(row.alignedAudioGroup === undefined ? savedGroups.get(embyPath) : row.alignedAudioGroup);
      const readable = await readableDirectory(containerPath);
      if (!readable) throw new Error(`HearAlong cannot read ${containerPath}. Check the container volume mapping.`);
      mappings.push({ embyPath, containerPath, ...(alignedAudioGroup ? { alignedAudioGroup } : {}), readable });
    }
    if (scopedMediaServer()) await updateScopedMediaServer(this.store, guard, server => { server.mediaPaths = mappings; });
    else await this.complete("media", "companion-audio", ({ configuration }) => { configuration.mediaPaths = mappings; }, guard);
    return mappings;
  }

  async saveCompanionAudio(body: Record<string, unknown>, guard = () => {}): Promise<void> {
    const { source, sources, pathMappings } = await parseAudioSourceConfig(body);
    await this.complete("companion-audio", "review", ({ configuration }) => {
      const audio = configuration.companionAudio;
      audio.source = source;
      if (sources) audio.sources = sources;
      else delete audio.sources;
      if (pathMappings) audio.pathMappings = pathMappings;
    }, guard);
  }

  async library(body: Record<string, unknown>, guard = () => {}): Promise<void> {
    const refreshIntervalMinutes = Number(body.refreshIntervalMinutes);
    const allowed = [0, 60, 360, 720, 1440];
    if (!allowed.includes(refreshIntervalMinutes)) throw new Error("Choose a valid library refresh schedule.");
    await this.store.update(({ configuration }) => { configuration.library = { refreshIntervalMinutes }; }, guard);
  }

  async finish(guard = () => {}): Promise<void> {
    await this.store.update(({ configuration }) => {
      const { setup } = configuration;
      const required: SetupStep[] = ["security", "emby", "access", "media", "companion-audio"];
      const override = primaryPathsOverride();
      if (!required.every(step => step === "media" && override ? override.status === "managed" : setup.completedSteps.includes(step))) {
        throw new Error("Save all required settings before enabling playback.");
      }
      setup.completed = true;
      setup.currentStep = "review";
      if (!setup.completedSteps.includes("review")) setup.completedSteps.push("review");
    }, guard);
    this.store.applyRuntime();
    await this.store.reconcileWorkerPolicy();
  }

  private async complete(step: SetupStep, next: SetupStep, change: Parameters<SetupStore["update"]>[0], guard: () => void): Promise<void> {
    await this.store.update((draft) => {
      change(draft);
      const { setup } = draft.configuration;
      if (!setup.completedSteps.includes(step)) setup.completedSteps.push(step);
      setup.completedSteps.sort((left, right) => setupSteps.indexOf(left) - setupSteps.indexOf(right));
      if (!setup.completed) setup.currentStep = next;
    }, guard);
    this.store.applyRuntime();
    if (step === "media") await this.store.reconcileWorkerPolicy();
  }
}
