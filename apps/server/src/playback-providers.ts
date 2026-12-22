import { mediaProviderName, type ControlRequest, type ManagedAccount, type MediaProvider } from "@hearalong/shared";
import type { EmbyItem, EmbyMediaStream, EmbySession, EmbyUser } from "./emby.js";
import { providerItemsPath, providerRequest, verifyProviderIdentity, type EmbyConnection } from "./emby-connection.js";
import { linkedProfilePolicy } from "./linked-profile.js";
import { PlaybackDenied } from "./playback-denied.js";
import { plexItemDetails, plexLibraryProfile, plexPlaybackCommand, plexSessions } from "./plex.js";
import {
  plexProfile,
  plexProfileConnection,
  verifyPlexProfileConnection,
  visiblePlexSessions,
} from "./plex-profile.js";

// Scope is request-local. Only the raw session read can be shared across accounts.
interface SessionScope {
  visible?: (allowed: EmbySession[]) => Promise<EmbySession[]>;
}

interface PlaybackProvider {
  profileLinked: (account: ManagedAccount) => boolean;
  authorize: (connection: EmbyConnection, listener?: ManagedAccount) => Promise<SessionScope | null>;
  sessions: (connection: EmbyConnection) => Promise<EmbySession[]>;
  item: (connection: EmbyConnection, id: string, userId: string) => Promise<EmbyItem>;
  catalogProfile: (connection: EmbyConnection, userId: string) => Promise<EmbyUser>;
  control: (connection: EmbyConnection, session: EmbySession, command: ControlRequest["command"]) => Promise<void>;
  selectAudio: (connection: EmbyConnection, session: EmbySession, stream: EmbyMediaStream) => Promise<void>;
}

function readProfile(connection: EmbyConnection, id: string) {
  return providerRequest<EmbyUser>(connection, `/Users/${encodeURIComponent(id)}`);
}

const profileProvider: PlaybackProvider = {
  profileLinked: account => Boolean(account.embyUserId),
  async authorize(connection, listener) {
    if (connection.serverId) await verifyProviderIdentity(connection);
    const id = listener?.embyUserId;
    if (id && !linkedProfilePolicy(await readProfile(connection, id), id, connection.provider)) return null;
    return {};
  },
  async sessions(connection) {
    const rows = await providerRequest<EmbySession[]>(connection, "/Sessions");
    const sampledAt = performance.now();
    return rows.map(row => ({ ...row, sampledAt }));
  },
  item(connection, id, userId) {
    const query = new URLSearchParams({ Fields: "Path,ProviderIds,MediaSources" });
    const pathname = providerItemsPath(connection, userId, query, id).replaceAll("%2C", ",");
    return providerRequest<EmbyItem>(connection, pathname);
  },
  async catalogProfile(connection, id) {
    const user = await readProfile(connection, id);
    if (user.Id !== id || user.Policy?.IsDisabled)
      throw new Error(`The configured ${mediaProviderName(connection.provider)} user is unavailable.`);
    return user;
  },
  control(connection, session, command) {
    const action = command === "pause" ? "Pause" : "Unpause";
    return providerRequest<void>(connection, `/Sessions/${encodeURIComponent(session.Id)}/Playing/${action}`, {
      method: "POST",
    });
  },
  selectAudio(connection, session, stream) {
    const endpoint = `/Sessions/${encodeURIComponent(session.Id)}/Command`;
    const args = { Index: String(stream.Index) };
    const named = connection.provider === "jellyfin";
    return providerRequest<void>(connection, named ? endpoint : endpoint + "/SetAudioStreamIndex", {
      method: "POST",
      body: JSON.stringify(named ? { Name: "SetAudioStreamIndex", Arguments: args } : { Arguments: args }),
    });
  },
};

const plexProvider: PlaybackProvider = {
  profileLinked: account => Boolean(account.embyUserId && plexProfile(account)?.userId === account.embyUserId),
  async authorize(connection, listener) {
    const profile = listener?.embyUserId ? plexProfile(listener) : undefined;
    if (listener?.embyUserId && profile?.userId !== listener.embyUserId) return null;
    const scoped = profile ? plexProfileConnection(connection, profile) : undefined;
    if (connection.serverId)
      await Promise.all([verifyProviderIdentity(connection), scoped && verifyPlexProfileConnection(scoped)]);
    return scoped ? { visible: allowed => visiblePlexSessions(scoped, allowed) } : {};
  },
  sessions: plexSessions,
  item: (connection, id) => plexItemDetails(connection, id),
  catalogProfile: plexLibraryProfile,
  control(connection, session, command) {
    return plexPlaybackCommand(connection, session.DeviceId, command === "pause" ? "pause" : "play");
  },
  selectAudio(connection, session, stream) {
    if (!stream.ProviderStreamId)
      throw new PlaybackDenied(409, "Choose this track on the Plex player. It cannot be selected remotely.");
    return plexPlaybackCommand(connection, session.DeviceId, "setStreams", stream.ProviderStreamId);
  },
};

export const playbackProviders: Record<MediaProvider, PlaybackProvider> = {
  emby: profileProvider,
  jellyfin: profileProvider,
  plex: plexProvider,
};
