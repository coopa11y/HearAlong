import { mediaProviderName, type ManagedAccount, type SessionStatus } from "@hearalong/shared";
import { embyConnection, type EmbyConnection } from "./emby-connection.js";
import {
  playbackSessionAccess,
  embyAudioStreamOptions,
  selectActivePlaybackSession,
  type EmbyItem,
  type EmbySession,
} from "./emby.js";
import { resolveCompanionAudio, type ResolvedAudio } from "./media.js";
import { playbackEdition, playbackIdentity, playbackTarget, type verifiedReceiver } from "./playback-edition.js";
import { audioGeneration } from "./playback-generation.js";
import { freshSample, timedSession, timingUnavailable, type TimedSession } from "./playback-timing.js";

const ticksToMs = (ticks: number): number => Math.round(ticks / 10_000);

export interface StatusWithSource {
  status: SessionStatus;
  source: ResolvedAudio;
  playbackIdentity?: string;
  sampledAt?: number;
  waitingForTiming?: boolean;
}

/** A listener check can span a seek, pause or track switch. Use one authorized receiver sample. */
export function playbackResponse(
  result: StatusWithSource,
  requestedAt: number,
  verified?: Awaited<ReturnType<typeof verifiedReceiver>>,
): SessionStatus {
  const { status } = result;
  if (result.waitingForTiming) throw timingUnavailable();
  if (!status.nowPlaying) return status;
  const fresh = verified?.session;
  if (fresh && !timedSession(fresh)) throw timingUnavailable();
  const paused = fresh ? fresh.PlayState.IsPaused : status.nowPlaying.paused;
  const sampledAt = fresh ? fresh.sampledAt : result.sampledAt;
  const now = performance.now();
  if (!freshSample(sampledAt, now) || (result.sampledAt !== undefined && sampledAt < result.sampledAt))
    throw timingUnavailable();
  return {
    ...status,
    ...(verified && televisionTracks(verified.session, status.provider, verified.edition)),
    nowPlaying: {
      ...status.nowPlaying,
      positionMs: fresh ? ticksToMs(fresh.PlayState.PositionTicks) : status.nowPlaying.positionMs,
      paused,
    },
    availableSessions: verified
      ? status.availableSessions.map(row => (row.id === verified.session.Id ? { ...row, paused } : row))
      : status.availableSessions,
    checkedAt: new Date().toISOString(),
    serverElapsedMs: Math.max(0, Math.round(now - requestedAt)),
    positionSampleAgeMs: Math.round(now - sampledAt),
  };
}

function nowPlaying(
  details: EmbyItem,
  session: TimedSession,
  provider: EmbyConnection["provider"],
  durationTicks?: number,
) {
  const episode =
    details.IndexNumber == null
      ? null
      : `S${String(details.ParentIndexNumber ?? 0).padStart(2, "0")}E${String(details.IndexNumber).padStart(2, "0")}`;
  return {
    id: provider === "emby" ? details.Id : `${provider}:${details.Id}`,
    title: details.SeriesName ?? details.Name ?? "Now playing",
    subtitle: details.SeriesName ? `${episode ? `${episode} · ` : ""}${details.Name ?? "Episode"}` : null,
    seriesName: details.SeriesName ?? null,
    positionMs: ticksToMs(session.PlayState.PositionTicks),
    durationMs: ticksToMs(durationTicks ?? 0),
    paused: session.PlayState.IsPaused,
  };
}

function emptyPlayback(
  provider: EmbyConnection["provider"],
  availableSessions: SessionStatus["availableSessions"],
  accessIssue?: string,
): StatusWithSource {
  const providerName = mediaProviderName(provider);
  const empty = { available: false as const, streamIndex: null, streamTitle: null, streams: [] };
  return {
    status: {
      state: accessIssue ? "unavailable" : "idle",
      provider,
      sessionId: null,
      deviceName: null,
      availableSessions,
      nowPlaying: null,
      televisionAudio: { selectedIndex: null, streams: [] },
      companionAudio: {
        ...empty,
        reason: accessIssue ?? `Start a movie or episode on a ${providerName} playback device.`,
      },
      checkedAt: new Date().toISOString(),
    },
    source: { ...empty, reason: accessIssue ?? `No ${providerName} playback session is active.`, path: null },
  };
}

function televisionTracks(
  session: EmbySession,
  provider: SessionStatus["provider"],
  edition: Awaited<ReturnType<typeof playbackEdition>>,
) {
  const streams = embyAudioStreamOptions(edition?.streams ?? [], provider === "plex");
  const selection = session.PlayState?.AudioStreamIndex ?? edition?.source?.DefaultAudioStreamIndex;
  return {
    supportsRemoteControl: Boolean(edition) && session.SupportsRemoteControl !== false,
    supportsRemoteAudioSelection: Boolean(
      streams.length &&
      session.SupportsRemoteControl !== false &&
      session.SupportedCommands?.includes("SetAudioStreamIndex"),
    ),
    televisionAudio: {
      selectedIndex: streams.find(track => track.index === selection)?.index ?? null,
      streams,
    },
  };
}

export async function currentStatus(preferredSessionId?: string, account?: ManagedAccount): Promise<StatusWithSource> {
  const connection = embyConnection();
  const provider = connection.provider;
  const providerName = mediaProviderName(provider);
  const { sessions, accessIssue } = await playbackSessionAccess(account, connection);
  const timed = sessions.filter(timedSession);
  const session = selectActivePlaybackSession(timed, undefined, preferredSessionId);
  const availableSessions = timed.map(candidate => ({
    id: candidate.Id,
    deviceName: candidate.DeviceName ?? candidate.Client ?? `${providerName} playback device`,
    title: candidate.NowPlayingItem?.SeriesName ?? candidate.NowPlayingItem?.Name ?? "Now playing",
    paused: candidate.PlayState.IsPaused,
  }));
  if (!session?.NowPlayingItem || !timedSession(session)) {
    if (sessions.some(row => !preferredSessionId || row.Id === preferredSessionId))
      return { ...emptyPlayback(provider, availableSessions, timingUnavailable().message), waitingForTiming: true };
    return emptyPlayback(provider, availableSessions, accessIssue);
  }
  const sampledAt = session.sampledAt;
  const edition = await playbackEdition(session, connection, account?.role === "listener");
  const source: ResolvedAudio = edition
    ? await resolveCompanionAudio(edition.mediaPath, account?.id)
    : {
        available: false,
        reason: `${providerName} did not identify the playing edition. Try rejoining once it is available.`,
        path: null,
        streamIndex: null,
        streamTitle: null,
        streams: [],
      };
  if (connection.source !== embyConnection().source) throw new Error("The media server connection changed.");
  return {
    sampledAt,
    playbackIdentity: playbackIdentity(session),
    status: {
      state: source.available ? "ready" : "unavailable",
      playbackTarget: playbackTarget(connection, session, edition),
      provider,
      ...televisionTracks(session, provider, edition),
      sessionId: session.Id,
      deviceName: session.DeviceName ?? session.Client ?? `${providerName} playback device`,
      availableSessions,
      nowPlaying: nowPlaying(edition?.item ?? session.NowPlayingItem, session, provider, edition?.durationTicks),
      companionAudio: {
        available: source.available,
        reason: source.reason,
        streamIndex: source.streamIndex,
        streamTitle: source.streamTitle,
        streams: source.streams.map(track => {
          const generation = audioGeneration(source.inputs?.get(track.index));
          return generation ? { ...track, generation } : track;
        }),
      },
      checkedAt: new Date().toISOString(),
      positionSampleAgeMs: Math.round(performance.now() - sampledAt),
    },
    source,
  };
}
