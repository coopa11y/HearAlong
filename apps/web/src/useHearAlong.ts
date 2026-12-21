import { useCallback, useEffect, useRef, useState } from "react";
import type { NextEpisodeBehavior, SessionStatus } from "@hearalong/shared";
import { useTelevisionControls } from "./session/useTelevisionControls.js";
import { useTrackChanges } from "./session/useTrackChanges.js";
import type { ListeningState } from "./components/listeningState.js";
import { useStatusContinuity } from "./session/useStatusContinuity.js";
import { usePlaybackClock } from "./session/usePlaybackClock.js";
import { useCompanionAudio } from "./media/useCompanionAudio.js";
import { useSessionPolling, useSessionStatus } from "./session/useSessionStatus.js";
import type { CompanionPreference } from "./session/preferredCompanion.js";
import { useEpisodeFollowing } from "./session/useEpisodeFollowing.js";
import { usePlaybackAnnouncements } from "./session/usePlaybackAnnouncements.js";
import { setupApi } from "./api/setupApi.js";
import { samePlaybackTarget } from "./session/playbackCommand.js";
import { readDeviceValue, saveDeviceValue } from "./api/deviceStorage.js";
import { usePlaybackActionErrors } from "./session/usePlaybackActionErrors.js";

export function useHearAlong(allowControl = true, accountId?: string, nextEpisodePreference?: NextEpisodeBehavior, visible = true, companionPreference?: CompanionPreference) {
  const offsetKey = accountId && accountId !== "owner" ? `hearalong:offset:v1:${accountId}` : "hearalong-offset-ms";
  const session = useSessionStatus(accountId, companionPreference);
  const {
    status, statusRef, loading, connectionError, fetchStatus, reconnecting,
    selectedTelevisionStreamIndex,
    selectedCompanionStreamIndex,
    companionStreamIndexRef,
    chooseSession,
    companionForJoin,
  } = session;
  const { error, dialogError, setError, setTrackError, clearTrackError } = usePlaybackActionErrors(status, statusRef, connectionError);
  const canControl = allowControl && status.supportsRemoteControl !== false;
  const [offsetMs, setOffsetMs] = useState(() => {
    const saved = Number(readDeviceValue(offsetKey));
    return Number.isFinite(saved) ? Math.max(-5_000, Math.min(5_000, saved)) : 0;
  });
  const [initialBehavior, setInitialBehavior] = useState<NextEpisodeBehavior>("always");
  const [connecting, setConnecting] = useState(false);
  const nextEpisodeBehavior = nextEpisodePreference ?? initialBehavior;
  useEffect(() => {
    if (nextEpisodePreference !== undefined) return;
    void setupApi.playbackPreferences()
      .then((preferences) => {
        if (["always", "ask", "stop"].includes(preferences.nextEpisodeBehavior)) {
          setInitialBehavior(preferences.nextEpisodeBehavior);
        }
      })
      .catch(() => setError("HearAlong could not load the playback preference."));
  }, [nextEpisodePreference, setError]);
  const companionAudio = useCompanionAudio({
    offsetMs,
    companionStreamIndexRef,
    statusRef,
    fetchStatus,
    setError,
    reconnecting,
  });
  const {
    joined,
    setJoined,
    driftMs,
    sourceIndexRef,
    joinedItemIdRef: joinedItemId,
    joiningRef,
    startAudio,
    prepareForSourceChange,
    releasePlayback,
    holdPlayback,
    recoverPlayback,
    synchronizePhonePlayback,
    resumeRequired,
    interrupted,
    recovering,
    announcement: recoveryAnnouncement,
    repairPlayback,
  } = companionAudio;
  useSessionPolling(session, visible || joined || connecting || recovering);
  const playbackAnnouncement = usePlaybackAnnouncements(joined, status.nowPlaying, recoveryAnnouncement);

  const commandGeneration = useRef(0);
  const joinTarget = useRef<SessionStatus | null>(null);
  const beginCommand = useCallback((target: SessionStatus) => {
    const generation = ++commandGeneration.current;
    return () => commandGeneration.current === generation && samePlaybackTarget(statusRef.current, target);
  }, [statusRef]);

  const join = useCallback(async () => {
    const next = statusRef.current;
    if (reconnecting || joiningRef.current || !next.sessionId || !next.nowPlaying || !next.companionAudio.available) return;
    const active = beginCommand(next);
    setError(null);
    const generation = commandGeneration.current;
    joiningRef.current = true;
    joinTarget.current = next;
    setConnecting(true);
    const phonePlayback = startAudio(next, offsetMs, companionForJoin(), true);
    try {
      await phonePlayback;
      if (!active()) throw new Error("Primary playback changed while headphone audio was starting.");
      const confirmed = await fetchStatus();
      if (!active() || !confirmed?.companionAudio.available || !samePlaybackTarget(confirmed, next)) {
        throw new Error("The media server did not confirm the television playback state.");
      }
      await synchronizePhonePlayback(confirmed, true);
      if (!active()) throw new Error("Primary playback changed while headphone audio was starting.");
      // Only expose playback controls once they can accept commands.
      setJoined(true);
      if (accountId) void setupApi.recordListening(next.sessionId, next.nowPlaying.id).catch(() => undefined);
    } catch (reason) {
      if (commandGeneration.current !== generation) return;
      releasePlayback();
      setJoined(false);
      setError(reason instanceof Error ? reason.message : "The phone could not start companion audio.");
    } finally {
      if (commandGeneration.current === generation) {
        joinTarget.current = null;
        joiningRef.current = false;
        setConnecting(false);
      }
    }
  }, [accountId, beginCommand, companionForJoin, fetchStatus, joiningRef, offsetMs, reconnecting, releasePlayback, setError, setJoined, startAudio, statusRef, synchronizePhonePlayback]);

  useEffect(() => () => { commandGeneration.current += 1; }, []);

  const leave = useCallback(() => {
    commandGeneration.current += 1;
    joinTarget.current = null;
    joiningRef.current = false;
    setConnecting(false);
    releasePlayback();
    setJoined(false);
  }, [joiningRef, releasePlayback, setJoined]);

  const { changingTrack, cancel, changeTelevisionStream, changeCompanionStream } = useTrackChanges({
    session, audio: companionAudio, canControl, offsetMs, setTrackError, setError, leave,
  });
  useEffect(() => {
    if (!joined && !connecting) {
      if (changingTrack === "headphone") cancel();
      return;
    }
    const source = sourceIndexRef.current;
    const lostStream = status.nowPlaying?.id === joinedItemId.current && source !== null
      && !status.companionAudio.streams.some(track => track.index === source);
    if (session.accessLost || (joinTarget.current && !samePlaybackTarget(status, joinTarget.current))
      || (status.nowPlaying && (!status.companionAudio.available || lostStream))) {
      leave();
      if (lostStream && status.companionAudio.available) setError("The selected headphone track is no longer available. Choose another track and join again.");
    }
  }, [joined, connecting, status, session.accessLost, joinedItemId, sourceIndexRef, leave, cancel, setError, changingTrack]);

  const unconfirmed = useStatusContinuity({ joined, status, reconnecting, joining: joiningRef,
    hold: holdPlayback, repair: recoverPlayback, leave });

  const toggleTvPlayback = useTelevisionControls({ session, audio: companionAudio, enabled: joined && canControl && !unconfirmed,
    beginCommand, setError, leave });

  const episodeFollowing = useEpisodeFollowing({
    joined,
    recordHistory: Boolean(accountId),
    behavior: nextEpisodeBehavior,
    status,
    offsetMs,
    companionStreamIndexRef,
    joinedItemIdRef: joinedItemId,
    joiningRef,
    fetchStatus,
    startAudio,
    suspendPlayback: prepareForSourceChange,
    synchronizePhonePlayback,
    leave,
    setError,
  });

  usePlaybackClock(status, offsetMs, companionAudio, !unconfirmed && !resumeRequired && !interrupted);

  const adjustOffset = useCallback((change: number) => {
    const next = Math.max(-5_000, Math.min(5_000, offsetMs + change));
    setOffsetMs(next);
    saveDeviceValue(offsetKey, String(next));
  }, [offsetKey, offsetMs]);

  const selectSession = useCallback((sessionId: string) => {
    cancel();
    leave();
    chooseSession(sessionId);
  }, [chooseSession, leave, cancel]);

  function reportState(): ListeningState {
    if (connecting) return "connecting";
    if (!joined) return "idle";
    if (unconfirmed) return "reconnecting";
    if (episodeFollowing.pendingStatus) return "confirm";
    if (!status.nowPlaying) return "waiting";
    if (recovering || episodeFollowing.transitioning || changingTrack === "headphone") return "resuming";
    if (resumeRequired) return "interrupted";
    if (interrupted) return "suspended";
    return status.nowPlaying.paused ? "paused" : "listening";
  }

  return {
    status, loading, error, dialogError, clearTrackError, joined, offsetMs, driftMs, nextEpisodeBehavior, canControl, connecting, unconfirmed,
    pendingNextEpisode: episodeFollowing.pendingStatus?.nowPlaying ?? null,
    listeningState: reportState(), changingTrack, transitioning: episodeFollowing.transitioning,
    selectedSessionId: session.selectedSessionId, choosingDevice: session.choosingDevice,
    resumeRequired,
    recovering,
    announcement: playbackAnnouncement,
    selectedTelevisionStreamIndex, selectedCompanionStreamIndex,
    join, leave: () => { cancel(); leave(); }, adjustOffset, toggleTvPlayback,
    repairPlayback,
    continueToNextEpisode: episodeFollowing.continueFollowing,
    stopAtEpisodeBoundary: episodeFollowing.stopFollowing,
    changeTelevisionStream, changeCompanionStream, selectSession,
  };
}
