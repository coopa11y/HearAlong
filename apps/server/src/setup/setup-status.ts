import { providerReadiness, setupSteps, type SetupStatus } from "@hearalong/shared";
import { config } from "../config.js";
import { scopedMediaServer } from "../media-server-scope.js";
import { companionPathsOverride, primaryPathsOverride } from "../path-overrides.js";
import { defaultPreferences } from "./account-playback-store.js";
import { mediaServerSummaries } from "./media-servers.js";
import { mediaServerIdentity } from "./provider-identity.js";
import type { SetupStore } from "./store.js";

export function setupStatus(store: SetupStore, locked: boolean): SetupStatus {
  const value = store.configuration;
  const scoped = scopedMediaServer();
  const mode = scoped || value.setup.completed ? "ready" : "setup";
  if (locked) {
    return {
      mode,
      locked: true,
      ownerPasswordConfigured: Boolean(store.secrets.ownerPasswordHash),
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
  const completedSteps = setupSteps.filter(step =>
    step === "media" && mediaOverride ? mediaOverride.status === "managed" : value.setup.completedSteps.includes(step),
  );
  const { url, serverName, provider } = scoped ?? value.emby;
  const mediaServers = mediaServerSummaries(store);
  const selected = mediaServers.find(server => server.id === (scoped?.id ?? "default"));
  return {
    mode,
    locked,
    ownerPasswordConfigured: Boolean(store.secrets.ownerPasswordHash),
    currentStep: value.setup.currentStep,
    completedSteps,
    workerPolicyPending: store.workerPolicyPending,
    mediaServers,
    ...(store.secrets.ownerPasswordHash ? { readiness: providerReadiness(mode, completedSteps, selected) } : {}),
    draft: {
      ownerName: value.owner.name,
      emby: {
        url,
        serverName,
        ...(provider ? { provider } : {}),
        apiKeyConfigured: Boolean(scoped?.apiKey ?? store.secrets.embyApiKey),
        ...(url ? { serverIdentity: mediaServerIdentity(scoped ?? value.emby) } : {}),
      },
      access: { ...access, allowedDevices: access.deviceSelectionVersion === 1 ? [...access.allowedDevices] : [] },
      mediaPaths: structuredClone(mediaOverride?.mappings ?? scoped?.mediaPaths ?? value.mediaPaths),
      ...(mediaOverride ? { mediaPathsOverride: mediaOverride.status } : {}),
      companionAudio: {
        ...value.companionAudio,
        processingDevice: "cpu",
        preparedAudioPath: config.alignedAudioRoot,
        pathMappings: structuredClone(audioOverride?.mappings ?? value.companionAudio.pathMappings),
        ...(audioOverride ? { pathMappingsOverride: audioOverride.status } : {}),
      },
      arrIntegration: {
        ...value.arrIntegration,
        enabled: false,
        automaticRepair: false,
        sourcePolicy: "keep",
        replaceUnhealthyPrimary: false,
      },
      playback: { ...defaultPreferences },
      library: { ...value.library },
    },
  };
}
