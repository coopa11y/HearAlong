import { useCallback, useEffect, useState, type RefObject } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { headphonePrerollMs, repairAudioSession, requiresPlaybackGesture } from "./playbackSupport.js";
import {
  useAudioInterruptionRecovery,
  usePlaybackWatchdog,
  useVisibilityPlaybackRecovery,
} from "./usePlaybackLifecycle.js";
import { useCompanionAudioResources } from "./useCompanionAudioResources.js";
import { useCompanionSource, useSynchronizePlayback } from "./useCompanionSource.js";
import { headphoneSourceIssue, samePlaybackTarget } from "../session/playbackCommand.js";

interface CompanionAudioOptions {
  offsetMs: number;
  companionStreamIndexRef: RefObject<number | null>;
  statusRef: RefObject<SessionStatus>;
  fetchStatus: () => Promise<SessionStatus | null>;
  setError: (message: string | null) => void;
  reconnecting: boolean;
}

function useCompanionRecovery(
  options: CompanionAudioOptions,
  resources: ReturnType<typeof useCompanionAudioResources>,
  startAudio: ReturnType<typeof useCompanionSource>,
  synchronizePhonePlayback: ReturnType<typeof useSynchronizePlayback>,
) {
  const { offsetMs, companionStreamIndexRef, statusRef, fetchStatus, setError } = options;
  const {
    audioRef,
    timingObjectRef,
    failedSegmentRef,
    joinedTargetRef,
    interruptedRef,
    joiningRef,
    sourceIndexRef,
    recoveryInFlightRef,
    setResumeRequired,
    setAnnouncement,
    setRecovering,
    holdPlayback,
  } = resources;
  return useCallback(async () => {
    if (joiningRef.current || recoveryInFlightRef.current || !audioRef.current || !timingObjectRef.current) return;
    const operation = new AbortController();
    recoveryInFlightRef.current = operation;
    const target = statusRef.current;
    setRecovering(true);
    try {
      await repairAudioSession(operation.signal);
      if (operation.signal.aborted) return;
      const next = await fetchStatus();
      if (
        operation.signal.aborted ||
        !next?.nowPlaying ||
        !next.companionAudio.available ||
        !samePlaybackTarget(next, target) ||
        !samePlaybackTarget(joinedTargetRef.current, next)
      )
        return;
      if (headphoneSourceIssue(joinedTargetRef.current, next, sourceIndexRef.current)) return;
      if (failedSegmentRef.current) await startAudio(next, offsetMs, companionStreamIndexRef.current, true, true);
      if (operation.signal.aborted) return;
      await synchronizePhonePlayback(next, true);
      if (operation.signal.aborted) return;
      interruptedRef.current = false;
      setResumeRequired(false);
      setError(null);
    } catch (reasonCaught) {
      if (operation.signal.aborted) return;
      if (requiresPlaybackGesture(reasonCaught)) {
        holdPlayback();
        setResumeRequired(true);
        setAnnouncement("Companion audio needs your permission to resume.");
      } else setError(reasonCaught instanceof Error ? reasonCaught.message : "Companion audio could not recover.");
    } finally {
      if (recoveryInFlightRef.current === operation) {
        recoveryInFlightRef.current = null;
        setRecovering(false);
      }
    }
  }, [
    audioRef,
    companionStreamIndexRef,
    failedSegmentRef,
    fetchStatus,
    holdPlayback,
    interruptedRef,
    joinedTargetRef,
    joiningRef,
    offsetMs,
    setError,
    sourceIndexRef,
    startAudio,
    statusRef,
    synchronizePhonePlayback,
    timingObjectRef,
    recoveryInFlightRef,
    setRecovering,
    setResumeRequired,
    setAnnouncement,
  ]);
}

export function useCompanionAudio(options: CompanionAudioOptions) {
  const { offsetMs, companionStreamIndexRef, statusRef, setError, reconnecting } = options;
  const [joined, setJoined] = useState(false);
  const resources = useCompanionAudioResources(offsetMs);
  const {
    audioRef,
    timingObjectRef,
    recoverSourceRef,
    joinedTargetRef,
    lastPausedRef,
    lastOffsetRef,
    interruptedRef,
    recoveryTimerRef,
    joiningRef,
    driftMs,
    setDriftMs,
    progressSampleRef,
    sourceIndexRef,
    resumeRequired,
    setResumeRequired,
    announcement,
    setAnnouncement,
    recovering,
    detachSynchronization,
    prepareForSourceChange,
    releasePlayback,
    holdPlayback,
  } = resources;

  const startAudio = useCompanionSource(resources, offsetMs, companionStreamIndexRef, setError);
  const synchronizePhonePlayback = useSynchronizePlayback(resources, offsetMs, statusRef);

  const recoverPlayback = useCompanionRecovery(options, resources, startAudio, synchronizePhonePlayback);
  const requireUserResume = useCallback(() => {
    if (!timingObjectRef.current || joiningRef.current) return;
    holdPlayback();
    setResumeRequired(true);
    setAnnouncement("Companion audio stopped responding and needs your permission to resume.");
  }, [holdPlayback, joiningRef, timingObjectRef, setResumeRequired, setAnnouncement]);
  const onProgress = useCallback(
    (reason: string) => setAnnouncement(`Companion audio recovered after ${reason}.`),
    [setAnnouncement],
  );
  const expectedToPlay = useCallback(
    () =>
      !joiningRef.current &&
      Boolean(timingObjectRef.current) &&
      !resumeRequired &&
      headphonePrerollMs(statusRef.current, offsetMs) <= 0,
    [joiningRef, offsetMs, resumeRequired, statusRef, timingObjectRef],
  );
  const { requestRecovery, resetBudget } = usePlaybackWatchdog({
    joined: joined && !reconnecting,
    audioRef,
    statusRef,
    recoverPlayback,
    requireUserResume,
    onProgress,
    expectedToPlay,
  });
  useEffect(() => {
    recoverSourceRef.current = requestRecovery;
    return () => {
      recoverSourceRef.current = null;
    };
  }, [requestRecovery, recoverSourceRef]);
  useEffect(() => {
    if (!joined) resetBudget();
  }, [joined, resetBudget]);

  const interrupted = useAudioInterruptionRecovery({
    joined: joined && !reconnecting,
    audioRef,
    interruptedRef,
    recoveryTimerRef,
    detachSynchronization,
    recoverPlayback: requestRecovery,
  });
  useVisibilityPlaybackRecovery({
    joined: joined && !reconnecting,
    audioRef,
    statusRef,
    timingObjectRef,
    detachSynchronization,
    recoverPlayback: requestRecovery,
  });

  useEffect(
    () => () => {
      releasePlayback();
      if (audioRef.current instanceof HTMLElement) audioRef.current.remove();
    },
    [audioRef, releasePlayback],
  );

  return {
    joined,
    setJoined,
    driftMs,
    sourceIndexRef,
    progressSampleRef,
    setDriftMs,
    audioRef,
    timingObjectRef,
    joinedTargetRef,
    lastPausedRef,
    lastOffsetRef,
    joiningRef,
    startAudio,
    prepareForSourceChange,
    releasePlayback,
    holdPlayback,
    synchronizePhonePlayback,
    requireUserResume,
    resumeRequired,
    interrupted,
    recovering,
    announcement,
    repairPlayback: () => {
      resetBudget("manual repair");
      setAnnouncement("Companion audio repair requested. Checking playback.");
      return recoverPlayback();
    },
    recoverPlayback: requestRecovery,
  };
}
