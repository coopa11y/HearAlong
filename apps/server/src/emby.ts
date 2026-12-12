import { isDescribedTrack, mediaProviderName, type AudioStreamOption, type ManagedAccount } from "@hearalong/shared";
import { config } from "./config.js";
import { embyConnection, providerFetch, providerItemsPath, providerRequest, readProviderBytes, verifyProviderIdentity, type EmbyConnection } from "./emby-connection.js";
import { WorkLimit } from "./work-limit.js";
import { plexItemDetails, plexLibraryItems, plexLibraryProfile, plexSessions } from "./plex.js";
import { plexProfile, plexProfileCanSeeItem, plexProfileConnection, verifyPlexProfileConnection } from "./plex-profile.js";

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

interface EmbyItemsPage {
  Items?: EmbyItem[];
  TotalRecordCount?: number;
}

export interface EmbyImage {
  bytes: Buffer;
  contentType: string;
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
    .filter((session) => {
      const identity = `${session.Client ?? ""} ${session.DeviceName ?? ""}`;
      return (devicePattern.test(session.DeviceName ?? "") || devicePattern.test(identity)) && Boolean(session.NowPlayingItem);
    })
    .toSorted((left, right) => {
      const pausePriority = Number(left.PlayState?.IsPaused ?? false) - Number(right.PlayState?.IsPaused ?? false);
      if (pausePriority !== 0) return pausePriority;
      return Date.parse(right.LastActivityDate ?? "") - Date.parse(left.LastActivityDate ?? "");
    });
  if (preferredSessionId) {
    return active.find((session) => session.Id === preferredSessionId) ?? null;
  }
  return active[0] ?? null;
}

const sessionRequests = new Map<string, Promise<EmbySession[]>>();

export function deviceAllowed(id: string | undefined): boolean {
  const allowed = config.allowedPlaybackDevices;
  return allowed === null || Boolean(id && allowed.has(id));
}

export function hasProviderGrant(account: ManagedAccount, connection = embyConnection()): boolean {
  if (!connection.serverId || account.grantSource !== connection.grantSource) return false;
  if (account.embyUserId && !account.embyDeviceId) {
    return connection.provider !== "plex" || plexProfile(account)?.userId === account.embyUserId;
  }
  return Boolean(!account.embyUserId && account.embyDeviceId);
}

export function sessionAllowedFor(account: ManagedAccount, session: EmbySession, connection = embyConnection()): boolean {
  return account.role === "admin" || hasProviderGrant(account, connection) && Boolean(
    (account.embyUserId && account.embyUserId === session.UserId)
    || (account.embyDeviceId && account.embyDeviceId === session.DeviceId)
  );
}

export async function activePlaybackSessions(account?: ManagedAccount, connection = embyConnection()): Promise<EmbySession[]> {
  const key = connection.source;
  if (account?.role === "listener" && !hasProviderGrant(account, connection)) return [];
  const profile = account?.role === "listener" && connection.provider === "plex" ? plexProfile(account) : undefined;
  const scoped = profile ? plexProfileConnection(connection, profile) : undefined;
  if (connection.serverId) await Promise.all([verifyProviderIdentity(connection), scoped && verifyPlexProfileConnection(scoped)]);
  if (connection.provider !== "plex" && account?.role === "listener" && account.embyUserId) {
    if (!await enabledProfile(connection, account.embyUserId)) return [];
  }
  let pending = sessionRequests.get(key);
  if (!pending) {
    pending = (connection.provider === "plex" ? plexSessions(connection) : providerRequest<EmbySession[]>(connection, "/Sessions"))
      .finally(() => sessionRequests.delete(key));
    sessionRequests.set(key, pending);
  }
  const sessions = await pending;
  if (connection.source !== embyConnection().source) return [];
  const allowed = sessions.filter((session) => {
    const identity = `${session.Client ?? ""} ${session.DeviceName ?? ""}`;
    return deviceAllowed(session.DeviceId)
      && (config.playbackDevicePattern.test(session.DeviceName ?? "") || config.playbackDevicePattern.test(identity))
      && Boolean(session.NowPlayingItem) && (!account || sessionAllowedFor(account, session, connection));
  });
  if (!scoped) return allowed;
  // Check item permissions as this Plex user before returning a session or serving audio.
  const itemIds = [...new Set(allowed.flatMap(session => session.NowPlayingItem?.Id ?? []))].slice(0, 12);
  const visible = new Set(await Promise.all(itemIds.map(async id => await plexProfileCanSeeItem(scoped, id) ? id : null)));
  return connection.source === embyConnection().source ? allowed.filter(session => visible.has(session.NowPlayingItem?.Id ?? null)) : [];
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

async function enabledProfile(connection: EmbyConnection, id: string): Promise<boolean> {
  const user = await providerRequest<EmbyUser>(connection, `/Users/${encodeURIComponent(id)}`);
  return user.Id === id && Boolean(user.Policy && typeof user.Policy === "object" && !user.Policy.IsDisabled);
}

export async function itemDetails(id: string, userId = config.embyUserId, connection = embyConnection()): Promise<EmbyItem> {
  if (connection.provider === "plex") return plexItemDetails(connection, id);
  const query = new URLSearchParams({ Fields: "Path,ProviderIds,MediaSources" });
  const pathname = providerItemsPath(connection, userId, query, id).replaceAll("%2C", ",");
  return providerRequest<EmbyItem>(connection, pathname);
}

export async function libraryItems(connection: EmbyConnection = embyConnection(), userId = connection.profileId): Promise<EmbyItem[]> {
  if (connection.serverId) await verifyProviderIdentity(connection);
  if (connection.provider === "plex") return plexLibraryItems(connection);
  const items: EmbyItem[] = [];
  const seen = new Set<string>();
  const budget = AbortSignal.timeout(60_000);
  let bytes = 0;
  let expectedTotal: number | undefined;
  const pageSize = 500;
  const maxItems = 100_000;
  for (let startIndex = 0; startIndex <= maxItems; startIndex += pageSize) {
    budget.throwIfAborted();
    const query = new URLSearchParams({
      Recursive: "true",
      IncludeItemTypes: "Movie,Episode",
      Fields: connection.provider === "jellyfin" ? "Path,MediaSources,MediaStreams" : "Path,MediaSources,SeriesName,ParentIndexNumber,IndexNumber",
      EnableImages: "false",
      EnableUserData: "false",
      StartIndex: String(startIndex),
      Limit: String(pageSize),
      SortBy: "SortName",
      SortOrder: "Ascending",
    });
    const page = await providerRequest<EmbyItemsPage>(connection, providerItemsPath(connection, userId, query),
      { signal: AbortSignal.any([budget, AbortSignal.timeout(10_000)]) });
    const rows = page?.Items;
    const total = page?.TotalRecordCount;
    if (!Array.isArray(rows) || rows.length > pageSize || startIndex + rows.length > maxItems ||
        (total !== undefined && (!Number.isSafeInteger(total) || total < startIndex + rows.length || total > maxItems)) ||
        (startIndex > 0 && total !== expectedTotal)) throw new Error("Media library returned an invalid page or exceeds its item budget.");
    expectedTotal = total;
    bytes += Buffer.byteLength(JSON.stringify(rows));
    if (bytes > 96 * 1024 * 1024) throw new Error("Media library exceeds its refresh byte budget.");
    for (const row of rows) {
      if (!row || typeof row.Id !== "string" || !/^[\w-]{1,128}$/.test(row.Id) || seen.has(row.Id)) {
        throw new Error("The media library changed while refreshing. Retry the refresh.");
      }
      seen.add(row.Id);
    }
    items.push(...rows);
    if (total !== undefined ? items.length === total : rows.length < pageSize) return items;
    if (rows.length !== pageSize) throw new Error("Media library returned an incomplete page.");
  }
  throw new Error("Media library exceeds its refresh budget.");
}

const imageReads = new WorkLimit(4, 4);
const imageTypes = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"]);
export async function primaryImage(itemId: string, connection = embyConnection()): Promise<EmbyImage | null> {
  return imageReads.run("artwork", async () => {
    if (connection.serverId) await verifyProviderIdentity(connection);
    const query = new URLSearchParams({ maxWidth: "480", quality: "85" });
    const path = connection.provider === "plex" ? `/library/metadata/${encodeURIComponent(itemId)}/thumb`
      : `/Items/${encodeURIComponent(itemId)}/Images/Primary?${query}`;
    const response = await providerFetch(connection, path);
    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (!response.ok || !contentType || !imageTypes.has(contentType)) {
      void response.body?.cancel().catch(() => undefined);
      return null;
    }
    return { bytes: await readProviderBytes(response, 2 * 1024 * 1024), contentType };
  });
}


function isAudioDescription(stream: EmbyMediaStream): boolean {
  const label = `${stream.Title ?? ""} ${stream.DisplayTitle ?? ""}`;
  return isDescribedTrack(label, stream.IsVisualImpaired === true);
}

export function embyAudioStreamOptions(streams: EmbyMediaStream[]): AudioStreamOption[] {
  return streams
    .filter((stream) => stream.Type === "Audio")
    .map((stream) => ({
      index: stream.Index,
      label: stream.DisplayTitle ?? stream.Title ?? `${stream.Language ?? "Unknown language"} audio`,
      language: stream.Language ?? null,
      audioDescription: isAudioDescription(stream),
    }));
}
