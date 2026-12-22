import { useCallback, useEffect, useState } from "react";
import type { NextEpisodeBehavior } from "@hearalong/shared";
import type { ListeningState } from "./components/listeningState.js";
import { usePlaybackClock } from "./session/usePlaybackClock.js";
import { useCompanionAudio } from "./media/useCompanionAudio.js";
import { useSessionPolling, useSessionStatus } from "./session/useSessionStatus.js";
import type { CompanionPreference } from "./session/preferredCompanion.js";
import { useEpisodeFollowing } from "./session/useEpisodeFollowing.js";
import { usePlaybackAnnouncements } from "./session/usePlaybackAnnouncements.js";
import { setupApi } from "./api/setupApi.js";
import { readDeviceValue, saveDeviceValue } from "./api/deviceStorage.js";
import { usePlaybackActionErrors } from "./session/usePlaybackActionErrors.js";
import { useListeningControls } from "./session/useListeningControls.js";

function useListeningPreferences(
  accountId: string | undefined,
  nextEpisodePreference: NextEpisodeBehavior | undefined,
  setError: (message: string | null) => void,
) {
  const offsetKey = accountId && accountId !== "owner" ? `hearalong:offset:v1:${accountId}` : "hearalong-offset-ms";
  const [offsetMs, setOffsetMs] = useState(() => {
    const saved = Number(readDeviceValue(offsetKey));
    return Number.isFinite(saved) ? Math.max(-5_000, Math.min(5_000, saved)) : 0;
  });
  const [initialBehavior, setInitialBehavior] = useState<NextEpisodeBehavior>("always");
  const nextEpisodeBehavior = nextEpisodePreference ?? initialBehavior;
  useEffect(() => {
    if (nextEpisodePreference !== undefined) return;
    void setupApi
      .playbackPreferences()
      .then(preferences => {
        if (["always", "ask", "stop"].includes(preferences.nextEpisodeBehavior)) {
          setInitialBehavior(preferences.nextEpisodeBehavior);
        }
      })
      .catch(() => setError("HearAlong could not load the playback preference."));
  }, [nextEpisodePreference, setError]);
  const adjustOffset = useCallback(
    (change: number) => {
      const next = Math.max(-5_000, Math.min(5_000, offsetMs + change));
      setOffsetMs(next);
      saveDeviceValue(offsetKey, String(next));
    },
    [offsetKey, offsetMs],
  );
  return { offsetMs, adjustOffset, nextEpisodeBehavior };
}

export function useHearAlong(
  allowControl = true,
  accountId?: string,
  nextEpisodePreference?: NextEpisodeBehavior,
  visible = true,
  companionPreference?: CompanionPreference,
) {
  const session = useSessionStatus(accountId, companionPreference);
  const {
    status,
    statusRef,
    loading,
    connectionError,
    fetchStatus,
    reconnecting,
    selectedTelevisionStreamIndex,
    selectedCompanionStreamIndex,
    companionStreamIndexRef,
  } = session;
  const { error, dialogError, setError, setTrackError, clearTrackError } = usePlaybackActionErrors(
    status,
    statusRef,
    connectionError,
  );
  const canControl = allowControl && status.supportsRemoteControl !== false;
  const { offsetMs, adjustOffset, nextEpisodeBehavior } = useListeningPreferences(
    accountId,
    nextEpisodePreference,
    setError,
  );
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
    driftMs,
    joinedTargetRef,
    joiningRef,
    startAudio,
    prepareForSourceChange,
    synchronizePhonePlayback,
    resumeRequired,
    interrupted,
    recovering,
    announcement: recoveryAnnouncement,
    repairPlayback,
  } = companionAudio;
  const {
    join,
    leave,
    connecting,
    unconfirmed,
    changingTrack,
    changeTelevisionStream,
    changeCompanionStream,
    selectSession,
    toggleTvPlayback,
    stop,
  } = useListeningControls({
    session,
    audio: companionAudio,
    canControl,
    offsetMs,
    setError,
    setTrackError,
    recordHistory: Boolean(accountId),
  });
  useSessionPolling(session, visible || joined || connecting || recovering);
  const playbackAnnouncement = usePlaybackAnnouncements(joined, status.nowPlaying, recoveryAnnouncement);

  const episodeFollowing = useEpisodeFollowing({
    joined,
    recordHistory: Boolean(accountId),
    behavior: nextEpisodeBehavior,
    status,
    offsetMs,
    companionStreamIndexRef,
    joinedTargetRef,
    joiningRef,
    fetchStatus,
    startAudio,
    suspendPlayback: prepareForSourceChange,
    synchronizePhonePlayback,
    leave,
    setError,
  });

  usePlaybackClock(status, offsetMs, companionAudio, !unconfirmed && !resumeRequired && !interrupted);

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
    status,
    loading,
    error,
    dialogError,
    clearTrackError,
    joined,
    offsetMs,
    driftMs,
    nextEpisodeBehavior,
    canControl,
    connecting,
    unconfirmed,
    pendingNextEpisode: episodeFollowing.pendingStatus?.nowPlaying ?? null,
    listeningState: reportState(),
    changingTrack,
    transitioning: episodeFollowing.transitioning,
    selectedSessionId: session.selectedSessionId,
    choosingDevice: session.choosingDevice,
    resumeRequired,
    recovering,
    announcement: playbackAnnouncement,
    selectedTelevisionStreamIndex,
    selectedCompanionStreamIndex,
    join,
    leave: stop,
    adjustOffset,
    toggleTvPlayback,
    repairPlayback,
    continueToNextEpisode: episodeFollowing.continueFollowing,
    stopAtEpisodeBoundary: episodeFollowing.stopFollowing,
    changeTelevisionStream,
    changeCompanionStream,
    selectSession,
  };
}
