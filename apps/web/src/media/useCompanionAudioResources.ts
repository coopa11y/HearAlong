import { useCallback, useRef, useState } from "react";
import type { ITimingObject } from "timing-object";
import type { SessionStatus } from "@hearalong/shared";
import { setTimingsrcWithCustomUpdateFunction } from "timingsrc";
import { clearMediaSession, gentleSyncUpdate } from "./playbackSupport.js";

export function useCompanionAudioResources(offsetMs: number) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const timingObjectRef = useRef<ITimingObject | null>(null);
  const deleteTimingsrcRef = useRef<(() => void) | null>(null);
  const audioGenerationRef = useRef(0);
  const preparationRef = useRef<AbortController | null>(null);
  const disposeSourceRef = useRef<(() => void) | null>(null);
  const failedSegmentRef = useRef(false);
  const recoverSourceRef = useRef<((reason: string) => Promise<void>) | null>(null);
  const joinedTargetRef = useRef<SessionStatus | null>(null);
  const lastPausedRef = useRef<boolean | null>(null);
  const lastOffsetRef = useRef(offsetMs);
  const interruptedRef = useRef(false);
  const recoveryTimerRef = useRef<number | null>(null);
  const joiningRef = useRef(false);
  const [driftMs, setDriftMs] = useState(Number.POSITIVE_INFINITY);
  const progressSampleRef = useRef<number | null>(null);
  const sourceIndexRef = useRef<number | null>(null);
  const recoveryInFlightRef = useRef<AbortController | null>(null);
  const [resumeRequired, setResumeRequired] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [recovering, setRecovering] = useState(false);

  const detachSynchronization = useCallback(() => {
    deleteTimingsrcRef.current?.();
    deleteTimingsrcRef.current = null;
  }, [deleteTimingsrcRef]);

  const attachSynchronization = useCallback(() => {
    const audio = audioRef.current;
    const timingObject = timingObjectRef.current;
    if (!audio || !timingObject || deleteTimingsrcRef.current) return;
    deleteTimingsrcRef.current = setTimingsrcWithCustomUpdateFunction(audio, timingObject, gentleSyncUpdate);
  }, [audioRef, deleteTimingsrcRef, timingObjectRef]);

  const resetPlayback = useCallback(
    (clearSource: boolean) => {
      progressSampleRef.current = null;
      sourceIndexRef.current = null;
      setDriftMs(Number.POSITIVE_INFINITY);
      setResumeRequired(false);
      setAnnouncement("");
      audioGenerationRef.current += 1;
      preparationRef.current?.abort();
      preparationRef.current = null;
      disposeSourceRef.current?.();
      disposeSourceRef.current = null;
      failedSegmentRef.current = false;
      detachSynchronization();
      if (recoveryTimerRef.current !== null) {
        window.clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
      }
      interruptedRef.current = false;
      timingObjectRef.current = null;
      const audio = audioRef.current;
      audio?.pause();
      if (audio && clearSource) {
        audio.removeAttribute("src");
        audio.load();
      }
      if (clearSource) {
        joinedTargetRef.current = null;
        clearMediaSession();
      } else if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
    },
    [
      audioGenerationRef,
      audioRef,
      detachSynchronization,
      disposeSourceRef,
      failedSegmentRef,
      interruptedRef,
      joinedTargetRef,
      preparationRef,
      recoveryTimerRef,
      timingObjectRef,
    ],
  );

  const cancelRecovery = useCallback(() => {
    recoveryInFlightRef.current?.abort();
    recoveryInFlightRef.current = null;
    setRecovering(false);
  }, []);
  const prepareForSourceChange = useCallback(() => {
    cancelRecovery();
    resetPlayback(false);
  }, [cancelRecovery, resetPlayback]);
  const releasePlayback = useCallback(() => {
    cancelRecovery();
    resetPlayback(true);
  }, [cancelRecovery, resetPlayback]);
  const holdPlayback = useCallback(() => {
    progressSampleRef.current = null;
    setDriftMs(Number.POSITIVE_INFINITY);
    audioGenerationRef.current += 1;
    preparationRef.current?.abort();
    detachSynchronization();
    audioRef.current?.pause();
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  }, [audioGenerationRef, audioRef, detachSynchronization, preparationRef]);

  return {
    audioRef,
    timingObjectRef,
    audioGenerationRef,
    preparationRef,
    disposeSourceRef,
    failedSegmentRef,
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
    recoveryInFlightRef,
    resumeRequired,
    setResumeRequired,
    announcement,
    setAnnouncement,
    recovering,
    setRecovering,
    detachSynchronization,
    attachSynchronization,
    resetPlayback,
    cancelRecovery,
    prepareForSourceChange,
    releasePlayback,
    holdPlayback,
  };
}
