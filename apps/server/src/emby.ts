import { isDescribedTrack, mediaProviderName, type AudioStreamOption, type ManagedAccount } from "@hearalong/shared";
import { config } from "./config.js";
export { libraryItems, primaryImage, type EmbyImage } from "./provider-library.js";
import { DisabledProfileError, linkedProfilePolicy } from "./linked-profile.js";
import {
  embyConnection,
  providerItemsPath,
  providerRequest,
  verifyProviderIdentity,
  type EmbyConnection,
} from "./emby-connection.js";
import { deviceAllowed, matchesPlaybackPattern } from "./playback-devices.js";
import { plexItemDetails, plexLibraryProfile, plexSessions } from "./plex.js";
import {
  plexProfile,
  plexProfileCanSeeItem,
  plexProfileConnection,
  verifyPlexProfileConnection,
} from "./plex-profile.js";

export interface EmbyItem {
  Id: string;
  Name?: string;
  SeriesName?: string;
  SeriesId?: string;
  IndexNumber?: number;
  ParentIndexNumber?: number;
  RunTimeTicks?: number;
  Path?: string;
  Type?: string;
  MediaSources?: EmbyMediaSource[];
  MediaStreams?: EmbyMediaStream[];
}

export interface EmbyMediaStream {
  Index: number;
  ProviderStreamId?: string;
  Type?: string;
  Language?: string;
  Title?: string;
  DisplayTitle?: string;
  IsDefault?: boolean;
  IsHearingImpaired?: boolean;
  IsVisualImpaired?: boolean;
}

export interface EmbyMediaSource {
  Id?: string;
  Path?: string;
  RunTimeTicks?: number;
  DefaultAudioStreamIndex?: number;
  MediaStreams?: EmbyMediaStream[];
}

export interface EmbySession {
  /** Monotonic server timestamp, never copied from the provider or serialized to the browser. */
  sampledAt?: number;
  Id: string;
  UserId?: string;
  DeviceId?: string;
  Client?: string;
  DeviceName?: string;
  LastActivityDate?: string;
  SupportedCommands?: string[];
  SupportsRemoteControl?: boolean;
  NowPlayingItem?: EmbyItem;
  PlayState?: {
    PositionTicks?: number;
    IsPaused?: boolean;
    AudioStreamIndex?: number;
    MediaSourceId?: string;
  };
}

export interface EmbyUser {
  Id: string;
  Name: string;
  Policy?: {
    IsDisabled?: boolean;
  };
}

export function selectActivePlaybackSession(
  sessions: EmbySession[],
  devicePattern: RegExp = config.playbackDevicePattern,
  preferredSessionId?: string,
): EmbySession | null {
  const active = sessions
    .filter(
      session =>
        matchesPlaybackPattern(session.DeviceName, session.Client, devicePattern) && Boolean(session.NowPlayingItem),
    )
    .toSorted((left, right) => {
      const pausePriority = Number(left.PlayState?.IsPaused ?? false) - Number(right.PlayState?.IsPaused ?? false);
      if (pausePriority !== 0) return pausePriority;
      return Date.parse(right.LastActivityDate ?? "") - Date.parse(left.LastActivityDate ?? "");
    });
  if (preferredSessionId) {
    return active.find(session => session.Id === preferredSessionId) ?? null;
  }
  return active[0] ?? null;
}

const sessionRequests = new Map<string, Promise<EmbySession[]>>();

export function hasProviderGrant(account: ManagedAccount, connection = embyConnection()): boolean {
  if (!connection.serverId || account.grantSource !== connection.grantSource) return false;
  if (account.embyUserId && !account.embyDeviceId) {
    return connection.provider !== "plex" || plexProfile(account)?.userId === account.embyUserId;
  }
  return Boolean(!account.embyUserId && account.embyDeviceId);
}

// A disabled device is still linked for account management, but it no
// longer gives its listener access to this server's playback.
export function hasPlaybackGrant(account: ManagedAccount, connection = embyConnection()): boolean {
  return hasProviderGrant(account, connection) && (!account.embyDeviceId || deviceAllowed(account.embyDeviceId));
}

export function sessionAllowedFor(
  account: ManagedAccount,
  session: EmbySession,
  connection = embyConnection(),
): boolean {
  return (
    account.role === "admin" ||
    (hasPlaybackGrant(account, connection) &&
      Boolean(
        (account.embyUserId && account.embyUserId === session.UserId) ||
        (account.embyDeviceId && account.embyDeviceId === session.DeviceId),
      ))
  );
}

export async function activePlaybackSessions(
  account?: ManagedAccount,
  connection = embyConnection(),
): Promise<EmbySession[]> {
  return (await playbackSessionAccess(account, connection)).sessions;
}

export async function playbackSessionAccess(
  account: ManagedAccount | undefined,
  connection: EmbyConnection,
): Promise<{ sessions: EmbySession[]; accessIssue?: string }> {
  try {
    return { sessions: await allowedSessions(account, connection) };
  } catch (error) {
    if (error instanceof DisabledProfileError) return { sessions: [], accessIssue: error.message };
    throw error;
  }
}

async function allowedSessions(
  account: ManagedAccount | undefined,
  connection: EmbyConnection,
): Promise<EmbySession[]> {
  const key = connection.source;
  if (account?.role === "listener" && !hasPlaybackGrant(account, connection)) return [];
  const profile = account?.role === "listener" && connection.provider === "plex" ? plexProfile(account) : undefined;
  const scoped = profile ? plexProfileConnection(connection, profile) : undefined;
  if (connection.serverId)
    await Promise.all([verifyProviderIdentity(connection), scoped && verifyPlexProfileConnection(scoped)]);
  if (connection.provider !== "plex" && account?.role === "listener" && account.embyUserId) {
    const user = await providerRequest<EmbyUser>(connection, `/Users/${encodeURIComponent(account.embyUserId)}`);
    if (!linkedProfilePolicy(user, account.embyUserId, connection.provider)) return [];
  }
  let pending = sessionRequests.get(key);
  if (!pending) {
    pending = (
      connection.provider === "plex"
        ? plexSessions(connection)
        : providerRequest<EmbySession[]>(connection, "/Sessions").then(rows => {
            const sampledAt = performance.now();
            return rows.map(row => ({ ...row, sampledAt }));
          })
    ).finally(() => sessionRequests.delete(key));
    sessionRequests.set(key, pending);
  }
  const sessions = await pending;
  if (connection.source !== embyConnection().source) return [];
  const allowed = sessions.filter(
    session =>
      deviceAllowed(session.DeviceId) &&
      matchesPlaybackPattern(session.DeviceName, session.Client) &&
      Boolean(session.NowPlayingItem) &&
      (!account || sessionAllowedFor(account, session, connection)),
  );
  if (!scoped) return allowed;
  // Check item permissions as this Plex user before returning a session or serving audio.
  const itemIds = [...new Set(allowed.flatMap(session => session.NowPlayingItem?.Id ?? []))].slice(0, 12);
  const visible = new Set(
    await Promise.all(itemIds.map(async id => ((await plexProfileCanSeeItem(scoped, id)) ? id : null))),
  );
  return connection.source === embyConnection().source
    ? allowed.filter(session => visible.has(session.NowPlayingItem?.Id ?? null))
    : [];
}

export async function verifiedEmbyUser(): Promise<EmbyUser> {
  const connection = embyConnection();
  if (connection.serverId) await verifyProviderIdentity(connection);
  const userId = config.embyUserId;
  if (connection.provider === "plex") return plexLibraryProfile(connection, userId);
  const user = await providerRequest<EmbyUser>(connection, `/Users/${encodeURIComponent(userId)}`);
  if (user.Id !== userId || user.Policy?.IsDisabled) {
    throw new Error(`The configured ${mediaProviderName(connection.provider)} user is unavailable.`);
  }
  return user;
}

export async function itemDetails(
  id: string,
  userId = config.embyUserId,
  connection = embyConnection(),
): Promise<EmbyItem> {
  if (connection.provider === "plex") return plexItemDetails(connection, id);
  const query = new URLSearchParams({ Fields: "Path,ProviderIds,MediaSources" });
  const pathname = providerItemsPath(connection, userId, query, id).replaceAll("%2C", ",");
  return providerRequest<EmbyItem>(connection, pathname);
}

function isAudioDescription(stream: EmbyMediaStream): boolean {
  const label = `${stream.Title ?? ""} ${stream.DisplayTitle ?? ""}`;
  return isDescribedTrack(label, stream.IsVisualImpaired === true);
}

export function embyAudioStreamOptions(streams: EmbyMediaStream[], requireRemoteId = false): AudioStreamOption[] {
  return streams
    .filter(stream => stream.Type === "Audio")
    .map(stream => ({
      index: stream.Index,
      label: stream.DisplayTitle ?? stream.Title ?? `${stream.Language ?? "Unknown language"} audio`,
      language: stream.Language ?? null,
      audioDescription: isAudioDescription(stream),
      ...(requireRemoteId && !stream.ProviderStreamId ? { remoteSelectable: false } : {}),
    }));
}
