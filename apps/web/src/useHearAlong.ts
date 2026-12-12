import { useCallback, useEffect, useRef, useState } from "react";
import type { NextEpisodeBehavior, SessionStatus } from "@hearalong/shared";
import { controlSession, prepareTelevisionAudio } from "./api/hearAlongApi.js";
import { useStatusContinuity } from "./session/useStatusContinuity.js";
import { usePlaybackClock } from "./session/usePlaybackClock.js";
import { useCompanionAudio } from "./media/useCompanionAudio.js";
import { useMediaSessionControls } from "./media/usePlaybackLifecycle.js";
import { useSessionPolling, useSessionStatus } from "./session/useSessionStatus.js";
import type { CompanionPreference } from "./session/preferredCompanion.js";
import { useEpisodeFollowing } from "./session/useEpisodeFollowing.js";
import { usePlaybackAnnouncements } from "./session/usePlaybackAnnouncements.js";
import { setupApi } from "./api/setupApi.js";
import { samePlaybackTarget, waitForPlaybackState } from "./session/playbackCommand.js";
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
    chooseCompanionStream,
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
    setDriftMs,
    audioRef,
    joinedItemIdRef: joinedItemId,
    joiningRef,
    startAudio,
    prepareForSourceChange,
    releasePlayback,
    holdPlayback,
    recoverPlayback,
    synchronizePhonePlayback,
    resumeRequired,
    recovering,
    announcement: recoveryAnnouncement,
    repairPlayback,
  } = companionAudio;
  useSessionPolling(session, visible || joined || connecting || recovering);
  const playbackAnnouncement = usePlaybackAnnouncements(joined, status.nowPlaying, recoveryAnnouncement);

  const commandGeneration = useRef(0);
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
    setConnecting(true);
    const phonePlayback = startAudio(next, offsetMs, companionForJoin(), true);
    try {
      await phonePlayback;
      if (!active()) throw new Error("Primary playback changed while headphone audio was starting.");
      const confirmed = await fetchStatus();
      if (!active() || !confirmed || !samePlaybackTarget(confirmed, next)) {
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
        joiningRef.current = false;
        setConnecting(false);
      }
    }
  }, [accountId, beginCommand, companionForJoin, fetchStatus, joiningRef, offsetMs, reconnecting, releasePlayback, setError, setJoined, startAudio, statusRef, synchronizePhonePlayback]);

  useEffect(() => () => { commandGeneration.current += 1; }, []);

  const leave = useCallback(() => {
    commandGeneration.current += 1;
    joiningRef.current = false;
    setConnecting(false);
    releasePlayback();
    setJoined(false);
    setDriftMs(0);
  }, [joiningRef, releasePlayback, setDriftMs, setJoined]);

  const unconfirmed = useStatusContinuity({ joined, status, reconnecting, joining: joiningRef,
    hold: holdPlayback, repair: recoverPlayback, leave });

  const controlPlayback = useCallback(async (command: "pause" | "unpause") => {
    const current = statusRef.current;
    if (!canControl || joiningRef.current || !current.sessionId || !current.nowPlaying) return;
    const active = beginCommand(current);
    setError(null);
    const audio = audioRef.current;
    if (command === "pause") {
      audio?.pause();
    }

    try {
      await controlSession(current.sessionId, command);
    } catch {
      if (!active()) return;
      setError("HearAlong could not control primary playback.");
      await fetchStatus();
      return;
    }
    const confirmed = await waitForPlaybackState(current, command === "pause", fetchStatus, active);
    if (!active()) return;
    if (!confirmed) {
      setError("The media server did not confirm the television playback state.");
      return;
    }
    await synchronizePhonePlayback(confirmed, command === "unpause");
    if (active()) setError(null);
  }, [audioRef, beginCommand, canControl, fetchStatus, joiningRef, setError, statusRef, synchronizePhonePlayback]);

  useMediaSessionControls(joined && canControl && !unconfirmed, controlPlayback, leave);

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

  usePlaybackClock(status, offsetMs, companionAudio, !unconfirmed && !resumeRequired);

  const adjustOffset = useCallback((change: number) => {
    const next = Math.max(-5_000, Math.min(5_000, offsetMs + change));
    setOffsetMs(next);
    saveDeviceValue(offsetKey, String(next));
  }, [offsetKey, offsetMs]);

  const toggleTvPlayback = useCallback(async () => {
    if (!status.nowPlaying) return;
    await controlPlayback(status.nowPlaying.paused ? "unpause" : "pause");
  }, [controlPlayback, status.nowPlaying]);

  const changeTelevisionStream = useCallback(async (streamIndex: number) => {
    const current = statusRef.current;
    if (!canControl || joiningRef.current || !current.sessionId || !current.nowPlaying) return;
    const active = beginCommand(current);
    setTrackError(null);
    try {
      await prepareTelevisionAudio(current.sessionId, streamIndex);
    } catch (reason) {
      if (active()) setTrackError(reason instanceof Error ? reason.message : "HearAlong could not change the primary playback audio track.");
      return;
    }
    if (active()) {
      await fetchStatus();
    }
  }, [beginCommand, canControl, fetchStatus, joiningRef, setTrackError, statusRef]);

  const changeCompanionStream = useCallback((streamIndex: number) => {
    const previous = companionStreamIndexRef.current;
    const target = statusRef.current;
    setTrackError(null);
    chooseCompanionStream(streamIndex);
    if (!joined || !target.companionAudio.available) return;
    const active = beginCommand(target);
    void startAudio(target, offsetMs, streamIndex).catch(async () => {
      if (!active()) return;
      chooseCompanionStream(previous);
      try {
        await startAudio(target, offsetMs, previous);
        if (active()) setTrackError("That audio track did not start. HearAlong restored the previous track.");
      } catch {
        if (!active()) return;
        leave();
        setError("Companion audio stopped. Join again to use the previous track.");
      }
    });
  }, [beginCommand, chooseCompanionStream, companionStreamIndexRef, joined, leave, offsetMs, setError, setTrackError, startAudio, statusRef]);

  const selectSession = useCallback((sessionId: string) => {
    leave();
    chooseSession(sessionId);
  }, [chooseSession, leave]);

  return {
    status, loading, error, dialogError, clearTrackError, joined, offsetMs, driftMs, nextEpisodeBehavior, canControl, connecting, unconfirmed,
    pendingNextEpisode: episodeFollowing.pendingStatus?.nowPlaying ?? null,
    resumeRequired,
    recovering,
    announcement: playbackAnnouncement,
    selectedTelevisionStreamIndex, selectedCompanionStreamIndex,
    join, leave, adjustOffset, toggleTvPlayback,
    repairPlayback,
    continueToNextEpisode: episodeFollowing.continueFollowing,
    stopAtEpisodeBoundary: episodeFollowing.stopFollowing,
    changeTelevisionStream, changeCompanionStream, selectSession,
  };
}
