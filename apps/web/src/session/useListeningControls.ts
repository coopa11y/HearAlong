import { useCallback, useEffect } from "react";
import { useTelevisionControls } from "./useTelevisionControls.js";
import { useTrackChanges } from "./useTrackChanges.js";
import { usePlaybackJoin } from "./usePlaybackJoin.js";
import { headphoneSourceIssue, samePlaybackTarget } from "./playbackCommand.js";
import { useStatusContinuity } from "./useStatusContinuity.js";
import type { useSessionStatus } from "./useSessionStatus.js";
import type { useCompanionAudio } from "../media/useCompanionAudio.js";

interface ListeningControls {
  session: ReturnType<typeof useSessionStatus>;
  audio: ReturnType<typeof useCompanionAudio>;
  canControl: boolean;
  offsetMs: number;
  recordHistory: boolean;
  setTrackError: (message: string | null) => void;
  setError: (message: string | null) => void;
}

/** Keep changes of device, track and playback permission in the same cancellation lifecycle. */
export function useListeningControls({
  session,
  audio: companionAudio,
  canControl,
  offsetMs,
  recordHistory,
  setError,
  setTrackError,
}: ListeningControls) {
  const { status, chooseSession, reconnecting } = session;
  const { joined, sourceIndexRef, joinedTargetRef, joiningRef, holdPlayback, recoverPlayback } = companionAudio;
  const { join, leave, connecting, joinTarget, beginCommand } = usePlaybackJoin(
    session,
    companionAudio,
    offsetMs,
    recordHistory,
    setError,
  );

  const { changingTrack, cancel, changeTelevisionStream, changeCompanionStream } = useTrackChanges({
    session,
    audio: companionAudio,
    canControl,
    offsetMs,
    setTrackError,
    setError,
    leave,
  });
  useEffect(() => {
    if (!joined && !connecting) {
      if (changingTrack === "headphone") cancel();
      return;
    }
    const lostStream = headphoneSourceIssue(joinedTargetRef.current, status, sourceIndexRef.current);
    if (
      session.accessLost ||
      (joinTarget.current && !samePlaybackTarget(status, joinTarget.current)) ||
      (status.nowPlaying && (!status.companionAudio.available || lostStream))
    ) {
      leave();
      if (lostStream && status.companionAudio.available) setError(lostStream);
    }
  }, [
    joined,
    connecting,
    status,
    session.accessLost,
    joinedTargetRef,
    joinTarget,
    sourceIndexRef,
    leave,
    cancel,
    setError,
    changingTrack,
  ]);

  const unconfirmed = useStatusContinuity({
    joined,
    status,
    reconnecting,
    joining: joiningRef,
    hold: holdPlayback,
    repair: recoverPlayback,
    leave,
  });

  const toggleTvPlayback = useTelevisionControls({
    session,
    audio: companionAudio,
    enabled: joined && canControl && !unconfirmed,
    beginCommand,
    setError,
    leave,
  });

  const selectSession = useCallback(
    (sessionId: string) => {
      cancel();
      leave();
      chooseSession(sessionId);
    },
    [chooseSession, leave, cancel],
  );

  return {
    join,
    leave,
    connecting,
    unconfirmed,
    changingTrack,
    changeTelevisionStream,
    changeCompanionStream,
    selectSession,
    toggleTvPlayback,
    stop: () => {
      cancel();
      leave();
    },
  };
}
