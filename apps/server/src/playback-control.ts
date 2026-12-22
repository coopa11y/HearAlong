import type { ControlRequest } from "@hearalong/shared";
import { activePlaybackSessions, type EmbySession } from "./emby.js";
import { deviceAllowed } from "./playback-devices.js";
import { embyConnection, providerRequest, type EmbyConnection } from "./emby-connection.js";
import { playbackIdentity, verifiedReceiver } from "./playback-edition.js";
import { PlaybackDenied } from "./playback-denied.js";
import { plexPlaybackCommand } from "./plex.js";

export interface PreparedTelevisionAudio {
  streamIndex: number;
  streamTitle: string;
  changed: boolean;
}

function canSwitchTracks(session: EmbySession) {
  return session.SupportsRemoteControl !== false && session.SupportedCommands?.includes("SetAudioStreamIndex");
}

async function assertCurrentReceiver(
  connection: EmbyConnection,
  expected: EmbySession,
  target: string,
  trackChange: boolean,
) {
  const sessions = await activePlaybackSessions(undefined, connection);
  const current = sessions.find(candidate => candidate.Id === expected.Id);
  if (
    !current ||
    current.SupportsRemoteControl === false ||
    (trackChange && !canSwitchTracks(current)) ||
    playbackIdentity(current) !== playbackIdentity(expected) ||
    !(await verifiedReceiver(connection, current, target, false))
  ) {
    throw new PlaybackDenied(409, "Playback changed. Refresh HearAlong and check the current title.");
  }
}

export async function prepareTelevisionAudio(
  sessionId: string,
  requestedStreamIndex: number,
  expectedTarget: string,
  authorized = () => true,
): Promise<PreparedTelevisionAudio> {
  const connection = embyConnection();
  const sessions = await activePlaybackSessions(undefined, connection);
  const session = sessions.find(candidate => candidate.Id === sessionId);
  if (!session?.NowPlayingItem) {
    throw new PlaybackDenied(409, "The selected media session is no longer playing.");
  }
  if (!canSwitchTracks(session)) {
    throw new PlaybackDenied(409, "This playback device cannot switch audio tracks remotely.");
  }

  const edition = (await verifiedReceiver(connection, session, expectedTarget, false))?.edition;
  if (!edition) {
    throw new PlaybackDenied(409, "Playback changed. Choose a track for the current title and edition.");
  }
  const audioStreams = (edition.streams ?? []).filter(stream => stream.Type === "Audio");
  const stream = audioStreams.find(candidate => candidate.Index === requestedStreamIndex);
  if (!stream) {
    throw new PlaybackDenied(409, "The requested primary audio track is not available for this item.");
  }

  const changed = session.PlayState?.AudioStreamIndex !== stream.Index;
  if (changed) {
    if (connection.provider === "plex" && !stream.ProviderStreamId) {
      throw new PlaybackDenied(409, "Choose this track on the Plex player. It cannot be selected remotely.");
    }
    // Only a separate metadata lookup yields a different item object. Recheck
    // after that network round-trip, not on every inline stream selection.
    if (edition.item !== session.NowPlayingItem) await assertCurrentReceiver(connection, session, expectedTarget, true);
    if (!authorized() || connection.source !== embyConnection().source || !deviceAllowed(session.DeviceId)) {
      throw new Error("The playback authorization changed.");
    }
    if (connection.provider === "plex")
      await plexPlaybackCommand(connection, session.DeviceId, "setStreams", stream.ProviderStreamId);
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
  await providerRequest<void>(
    connection,
    connection.provider === "jellyfin" ? endpoint : endpoint + "/SetAudioStreamIndex",
    {
      method: "POST",
      body: JSON.stringify(
        connection.provider === "jellyfin"
          ? { Name: "SetAudioStreamIndex", Arguments: argumentsByName }
          : { Arguments: argumentsByName },
      ),
    },
  );
}

export async function controlSession(sessionId: string, body: ControlRequest, authorized = () => true): Promise<void> {
  const connection = embyConnection();
  const session = (await activePlaybackSessions(undefined, connection)).find(
    session => session.Id === sessionId && session.SupportsRemoteControl !== false,
  );
  if (!session) {
    throw new PlaybackDenied(409, "The playback session is not available. Refresh HearAlong and check the player.");
  }
  const edition = (await verifiedReceiver(connection, session, body.playbackTarget, false))?.edition;
  if (!edition) throw new PlaybackDenied(409, "Playback changed. Refresh HearAlong and check the current title.");
  if (edition.item !== session.NowPlayingItem)
    await assertCurrentReceiver(connection, session, body.playbackTarget, false);
  const command = body.command === "pause" ? "Pause" : "Unpause";
  if (!authorized() || connection.source !== embyConnection().source || !deviceAllowed(session.DeviceId))
    throw new Error("The playback authorization changed.");
  if (connection.provider === "plex")
    return plexPlaybackCommand(connection, session.DeviceId, body.command === "pause" ? "pause" : "play");
  await providerRequest<void>(connection, `/Sessions/${encodeURIComponent(sessionId)}/Playing/${command}`, {
    method: "POST",
  });
}
