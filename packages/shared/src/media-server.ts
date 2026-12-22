export const mediaProviders = ["emby", "jellyfin", "plex"] as const;
export type MediaProvider = (typeof mediaProviders)[number];

export const mediaProviderName = (provider?: MediaProvider): string =>
  ({ emby: "Emby", jellyfin: "Jellyfin", plex: "Plex" })[provider ?? "emby"];
export const isMediaProvider = (value: unknown): value is MediaProvider =>
  mediaProviders.some(provider => provider === value);

export interface MediaServerSummary {
  id: string;
  name: string;
  provider: MediaProvider;
  url?: string; // Shown to administrators only.
  ready: boolean;
  nextStep?: "access" | "media";
}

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
