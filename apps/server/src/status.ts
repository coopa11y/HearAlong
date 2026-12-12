import { mediaProviderName, type ManagedAccount, type SessionStatus } from "@hearalong/shared";
import { embyConnection, type EmbyConnection } from "./emby-connection.js";
import { activePlaybackSessions, embyAudioStreamOptions, selectActivePlaybackSession, type EmbyItem, type EmbySession } from "./emby.js";
import { resolveCompanionAudio, type ResolvedAudio } from "./media.js";
import { playbackEdition } from "./playback-edition.js";

const ticksToMs = (ticks: number | undefined): number => Math.round((ticks ?? 0) / 10_000);

export interface StatusWithSource {
  status: SessionStatus;
  source: ResolvedAudio;
  playbackIdentity?: string;
}

export const playbackIdentity = (session: EmbySession): string => JSON.stringify([
  session.Id, session.UserId, session.DeviceId, session.NowPlayingItem?.Id, session.PlayState?.MediaSourceId,
]);

function nowPlaying(details: EmbyItem, session: EmbySession, provider: EmbyConnection["provider"], durationTicks?: number) {
  const episode = details.IndexNumber == null
    ? null
    : `S${String(details.ParentIndexNumber ?? 0).padStart(2, "0")}E${String(details.IndexNumber).padStart(2, "0")}`;
  return {
    id: provider === "emby" ? details.Id : `${provider}:${details.Id}`,
    title: details.SeriesName ?? details.Name ?? "Now playing",
    subtitle: details.SeriesName ? `${episode ? `${episode} · ` : ""}${details.Name ?? "Episode"}` : null,
    seriesName: details.SeriesName ?? null,
    positionMs: ticksToMs(session.PlayState?.PositionTicks),
    durationMs: ticksToMs(durationTicks),
    paused: session.PlayState?.IsPaused ?? false,
  };
}

export async function currentStatus(preferredSessionId?: string, account?: ManagedAccount): Promise<StatusWithSource> {
  const connection = embyConnection();
  const provider = connection.provider;
  const providerName = mediaProviderName(provider);
  const sessions = await activePlaybackSessions(account, connection);
  const sampledAt = performance.now();
  const session = selectActivePlaybackSession(sessions, undefined, preferredSessionId);
  const availableSessions = sessions.map((candidate) => ({
    id: candidate.Id,
    deviceName: candidate.DeviceName ?? candidate.Client ?? `${providerName} playback device`,
    title: candidate.NowPlayingItem?.SeriesName ?? candidate.NowPlayingItem?.Name ?? "Now playing",
    paused: candidate.PlayState?.IsPaused ?? false,
  }));
  if (!session?.NowPlayingItem) {
    return {
      status: {
        state: "idle",
        provider,
        sessionId: null,
        deviceName: null,
        availableSessions,
        nowPlaying: null,
        televisionAudio: { selectedIndex: null, streams: [] },
        companionAudio: { available: false, reason: `Start a movie or episode on a ${providerName} playback device.`, streamIndex: null, streamTitle: null, streams: [] },
        checkedAt: new Date().toISOString(),
      },
      source: { available: false, reason: `No ${providerName} playback session is active.`, path: null, streamIndex: null, streamTitle: null, streams: [] },
    };
  }
  const edition = await playbackEdition(session, connection, account?.role === "listener");
  const source = edition
    ? await resolveCompanionAudio(edition.mediaPath, account?.id)
    : { available: false, reason: `${providerName} did not identify the playing edition. Try rejoining once it is available.`, path: null, streamIndex: null, streamTitle: null, streams: [] };
  if (connection.source !== embyConnection().source) throw new Error("The media server connection changed.");
  return {
    playbackIdentity: playbackIdentity(session),
    status: {
      state: source.available ? "ready" : "unavailable",
      provider,
      supportsRemoteControl: session.SupportsRemoteControl !== false,
      supportsRemoteAudioSelection: Boolean(edition?.streams?.length && session.SupportsRemoteControl !== false && session.SupportedCommands?.includes("SetAudioStreamIndex")),
      sessionId: session.Id,
      deviceName: session.DeviceName ?? session.Client ?? `${providerName} playback device`,
      availableSessions,
      nowPlaying: nowPlaying(edition?.item ?? session.NowPlayingItem, session, provider, edition?.durationTicks),
      televisionAudio: {
        selectedIndex: edition ? session.PlayState?.AudioStreamIndex ?? edition.source?.DefaultAudioStreamIndex ?? null : null,
        streams: embyAudioStreamOptions(edition?.streams ?? []),
      },
      companionAudio: {
        available: source.available,
        reason: source.reason,
        streamIndex: source.streamIndex,
        streamTitle: source.streamTitle,
        streams: source.streams,
      },
      checkedAt: new Date().toISOString(),
      positionSampleAgeMs: Math.round(performance.now() - sampledAt),
    },
    source,
  };
}
