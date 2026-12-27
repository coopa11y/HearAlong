import type {
  CompanionAudioPathMapping,
  CompanionAudioSource,
  CompanionAudioSources,
  MediaPathMapping,
  MediaProvider,
  PreparationTrack,
  SetupStep,
} from "@hearalong/shared";

export const CONFIG_SCHEMA_VERSION = 9;

export interface StoredMediaServer {
  id: string;
  url: string;
  serverName: string;
  provider: MediaProvider;
  serverId: string;
  access: StoredConfiguration["access"];
  mediaPaths: MediaPathMapping[];
}

export interface StoredConfiguration {
  schemaVersion: number;
  generation?: string;
  setup: {
    completed: boolean;
    currentStep: SetupStep;
    completedSteps: SetupStep[];
  };
  owner: { name: string };
  emby: { url: string; serverName: string; provider?: MediaProvider; serverId?: string };
  mediaServers?: StoredMediaServer[];
  pendingMediaServerRemovals?: Array<{ id: string; grantSource?: string; replacement?: true }>;
  access: {
    userId: string;
    userName: string;
    allowAllDevices: boolean;
    allowedDevices: string[];
    deviceSelectionVersion?: 1;
  };
  mediaPaths: MediaPathMapping[];
  companionAudio: {
    source: CompanionAudioSource;
    sources?: CompanionAudioSources;
    pathMappings: CompanionAudioPathMapping[];
    preparationTrack?: PreparationTrack;
    processingDevice: "auto" | "cpu" | "cuda";
    minimumConfidence: number;
  };
  arrIntegration: {
    enabled: boolean;
    sourcePolicy: "keep" | "delete-after-ready";
    retentionDays: number;
    automaticRepair: boolean;
    companionCandidateLimit: number;
    replaceUnhealthyPrimary: boolean;
  };
  library: { refreshIntervalMinutes: number };
}

export interface StoredSecrets {
  schemaVersion: number;
  generation?: string;
  setupCodeSalt: string;
  setupCodeHash: string;
  setupCodeExpiresAt?: number;
  ownerPasswordSalt: string;
  ownerPasswordHash: string;
  ownerSessionSigningKey: string;
  plexProfileEncryptionKey?: string;
  embyApiKey: string;
  mediaServerKeys?: Record<string, string>;
}

export const emptyConfiguration = (): StoredConfiguration => ({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  setup: { completed: false, currentStep: "security", completedSteps: [] },
  owner: { name: "" },
  emby: { url: "", serverName: "" },
  access: { userId: "", userName: "", allowAllDevices: true, allowedDevices: [] },
  mediaPaths: [],
  companionAudio: {
    source: "embedded",
    pathMappings: [],
    processingDevice: "cpu",
    minimumConfidence: 0.9,
  },
  arrIntegration: {
    enabled: false,
    sourcePolicy: "keep",
    retentionDays: 7,
    automaticRepair: false,
    companionCandidateLimit: 3,
    replaceUnhealthyPrimary: false,
  },
  library: { refreshIntervalMinutes: 360 },
});

export const emptySecrets = (): StoredSecrets => ({
  schemaVersion: CONFIG_SCHEMA_VERSION,
  setupCodeSalt: "",
  setupCodeHash: "",
  ownerPasswordSalt: "",
  ownerPasswordHash: "",
  ownerSessionSigningKey: "",
  embyApiKey: "",
});
