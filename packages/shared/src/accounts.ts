export type AccountRole = "admin" | "listener";

export interface SignedInAccount {
  avatarVersion?: string;
  rememberedDevice?: boolean;
  playbackAccess?: "none";
  id: string;
  username: string;
  role: AccountRole;
  owner: boolean;
  canBrowse?: boolean;
}

export interface ManagedAccount extends SignedInAccount {
  temporaryPasswordExpiresAt?: string;
  enabled: boolean;
  embyUserId: string | null;
  embyDeviceId: string | null;
  grantSource?: string | null;
  needsRelink?: boolean;
  plexProfileName?: string;
}

export interface PlexLinkStart {
  challenge: string;
  url: string;
}
export type PlexLinkStatus = { status: "pending" } | { status: "verified"; profileName: string };

export interface ListeningHistoryEntry {
  itemId: string;
  title: string;
  subtitle: string | null;
  listenedAt: string;
}
