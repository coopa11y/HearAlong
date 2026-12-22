import { isDescribedTrack, type AudioStreamOption, type ManagedAccount } from "@hearalong/shared";
import { config } from "./config.js";
export { libraryItems, primaryImage, type EmbyImage } from "./provider-library.js";
import { DisabledProfileError } from "./linked-profile.js";
import { embyConnection, verifyProviderIdentity, type EmbyConnection } from "./emby-connection.js";
import { deviceAllowed, matchesPlaybackPattern } from "./playback-devices.js";
import { playbackProviders } from "./playback-providers.js";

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
    return playbackProviders[connection.provider].profileLinked(account);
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
  const provider = playbackProviders[connection.provider];
  const scope = await provider.authorize(connection, account?.role === "listener" ? account : undefined);
  if (!scope) return [];
  let pending = sessionRequests.get(key);
  if (!pending) {
    pending = provider.sessions(connection).finally(() => sessionRequests.delete(key));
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
  if (!scope.visible) return allowed;
  const visible = await scope.visible(allowed);
  return connection.source === embyConnection().source ? visible : [];
}

export async function verifiedEmbyUser(): Promise<EmbyUser> {
  const connection = embyConnection();
  if (connection.serverId) await verifyProviderIdentity(connection);
  return playbackProviders[connection.provider].catalogProfile(connection, config.embyUserId);
}

export async function itemDetails(
  id: string,
  userId = config.embyUserId,
  connection = embyConnection(),
): Promise<EmbyItem> {
  return playbackProviders[connection.provider].item(connection, id, userId);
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
