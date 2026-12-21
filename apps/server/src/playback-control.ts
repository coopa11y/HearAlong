import type { ControlRequest } from "@hearalong/shared";
import { activePlaybackSessions } from "./emby.js";
import { deviceAllowed } from "./playback-devices.js";
import { embyConnection, providerRequest } from "./emby-connection.js";
import { playbackEdition } from "./playback-edition.js";
import { PlaybackDenied } from "./playback-denied.js";
import { plexPlaybackCommand } from "./plex.js";

export interface PreparedTelevisionAudio {
  streamIndex: number;
  streamTitle: string;
  changed: boolean;
}

export async function prepareTelevisionAudio(
  sessionId: string,
  requestedStreamIndex: number,
  authorized = () => true,
): Promise<PreparedTelevisionAudio> {
  const connection = embyConnection();
  const sessions = await activePlaybackSessions(undefined, connection);
  const session = sessions.find((candidate) => candidate.Id === sessionId);
  if (!session?.NowPlayingItem) {
    throw new Error("The selected media session is no longer playing.");
  }
  if (session.SupportsRemoteControl === false || !session.SupportedCommands?.includes("SetAudioStreamIndex")) {
    throw new PlaybackDenied(409, "This playback device cannot switch audio tracks remotely.");
  }

  const edition = await playbackEdition(session, connection);
  const audioStreams = (edition?.streams ?? []).filter((stream) => stream.Type === "Audio");
  const stream = audioStreams.find((candidate) => candidate.Index === requestedStreamIndex);
  if (!stream) {
    throw new PlaybackDenied(409, "The requested primary audio track is not available for this item.");
  }

  const changed = session.PlayState?.AudioStreamIndex !== stream.Index;
  if (changed) {
    if (!authorized() || connection.source !== embyConnection().source
      || !deviceAllowed(session.DeviceId)) {
      throw new Error("The playback authorization changed.");
    }
    if (connection.provider === "plex") await plexPlaybackCommand(connection, session.DeviceId, "setStreams", stream.ProviderStreamId);
    else await sendEmbyAudioCommand(connection, sessionId, stream.Index);
  }
  return {
    streamIndex: stream.Index,
    streamTitle: stream.DisplayTitle ?? stream.Title ?? `${stream.Language ?? "Selected"} audio`,
    changed,
  };
}

async function sendEmbyAudioCommand(connection: ReturnType<typeof embyConnection>, sessionId: string, index: number) {
  const endpoint = `/Sessions/${encodeURIComponent(sessionId)}/Command`;
  const argumentsByName = { Index: String(index) };
  await providerRequest<void>(connection, connection.provider === "jellyfin" ? endpoint : endpoint + "/SetAudioStreamIndex", {
      method: "POST",
      body: JSON.stringify(connection.provider === "jellyfin" ? { Name: "SetAudioStreamIndex", Arguments: argumentsByName } : { Arguments: argumentsByName }),
  });
}

export async function controlSession(sessionId: string, body: ControlRequest, authorized = () => true): Promise<void> {
  const connection = embyConnection();
  const session = (await activePlaybackSessions(undefined, connection)).find(session => session.Id === sessionId && session.SupportsRemoteControl !== false);
  if (!session) {
    throw new Error("The playback session is not available.");
  }
  const command = body.command === "pause" ? "Pause" : "Unpause";
  if (!authorized() || connection.source !== embyConnection().source) throw new Error("The playback authorization changed.");
  if (connection.provider === "plex") return plexPlaybackCommand(connection, session.DeviceId, body.command === "pause" ? "pause" : "play");
  await providerRequest<void>(connection, `/Sessions/${encodeURIComponent(sessionId)}/Playing/${command}`, {
    method: "POST",
  });
}
