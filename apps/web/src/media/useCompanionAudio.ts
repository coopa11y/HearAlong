import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { TimingObject } from "timing-object";
import { setTimingsrcWithCustomUpdateFunction } from "timingsrc";
import { loadCompanionSource } from "./companionSource.js";
import {
  clearMediaSession,
  ensurePageAudio,
  gentleSyncUpdate,
  ignoreExpectedPlayAbort,
  headphonePositionSeconds,
  headphonePrerollMs,
  repairAudioSession,
  requiresPlaybackGesture,
  setAudioSessionType,
} from "./playbackSupport.js";
import { useAudioInterruptionRecovery, usePlaybackWatchdog, useVisibilityPlaybackRecovery } from "./usePlaybackLifecycle.js";
import { useCompanionAudioResources } from "./useCompanionAudioResources.js";

interface CurrentRef<T> {
  current: T;
}

interface CompanionAudioOptions {
  offsetMs: number;
  companionStreamIndexRef: CurrentRef<number | null>;
  statusRef: CurrentRef<SessionStatus>;
  fetchStatus: () => Promise<SessionStatus | null>;
  setError: (message: string | null) => void;
  reconnecting: boolean;
}

export function useCompanionAudio(options: CompanionAudioOptions) {
  const { offsetMs, companionStreamIndexRef, statusRef, fetchStatus, setError, reconnecting } = options;
  const [joined, setJoined] = useState(false);
  const [driftMs, setDriftMs] = useState(0);
  const [resumeRequired, setResumeRequired] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [recovering, setRecovering] = useState(false);
  const resources = useCompanionAudioResources(offsetMs);
  const {
    audioRef, timingObjectRef, deleteTimingsrcRef, audioGenerationRef, preparationRef,
    disposeSourceRef, failedSegmentRef, recoverSourceRef,
    joinedItemIdRef, lastPausedRef, lastOffsetRef, interruptedRef,
    recoveryTimerRef, joiningRef,
  } = resources;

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

  const resetPlayback = useCallback((clearSource: boolean) => {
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
    if (clearSource) clearMediaSession();
  }, [audioGenerationRef, audioRef, detachSynchronization, disposeSourceRef, failedSegmentRef, interruptedRef, preparationRef, recoveryTimerRef, timingObjectRef]);

  const prepareForSourceChange = useCallback(() => resetPlayback(false), [resetPlayback]);
  const releasePlayback = useCallback(() => resetPlayback(true), [resetPlayback]);
  const holdPlayback = useCallback(() => {
    audioGenerationRef.current += 1;
    preparationRef.current?.abort();
    detachSynchronization();
    audioRef.current?.pause();
    if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
  }, [audioGenerationRef, audioRef, detachSynchronization, preparationRef]);

  const startAudio = useCallback(async (
    next: SessionStatus,
    targetOffsetMs = offsetMs,
    targetStreamIndex = companionStreamIndexRef.current,
    holdPaused = false,
    forceFile = false,
  ) => {
    if (!next.sessionId || !next.nowPlaying || !next.companionAudio.available) return;
    prepareForSourceChange();
    const attempt = new AbortController();
    preparationRef.current = attempt;
    const generation = audioGenerationRef.current;
    const targetSeconds = headphonePositionSeconds(next, targetOffsetMs);
    const paused = next.nowPlaying.paused || holdPaused || headphonePrerollMs(next, targetOffsetMs) > 0;
    const audio = ensurePageAudio(audioRef);
    Object.assign(audio, { preload: "auto", autoplay: true, muted: false, volume: 1 });
    joinedItemIdRef.current = next.nowPlaying.id;

    setAudioSessionType("playback");
    if ("mediaSession" in navigator) {
      if (typeof MediaMetadata !== "undefined") {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: next.nowPlaying.subtitle ?? next.nowPlaying.title,
          artist: next.nowPlaying.seriesName ?? "HearAlong",
          album: next.companionAudio.streamTitle ?? "Companion audio",
          artwork: [
            { src: "/hearalong-192.png", sizes: "192x192", type: "image/png" },
            { src: "/hearalong-512.png", sizes: "512x512", type: "image/png" },
          ],
        });
      }
      navigator.mediaSession.playbackState = paused ? "paused" : "playing";
    }
    const timingObject = new TimingObject();
    timingObjectRef.current = timingObject;
    lastPausedRef.current = paused;
    lastOffsetRef.current = targetOffsetMs;
    const ready = loadCompanionSource(audio, {
      sessionId: next.sessionId, itemId: next.nowPlaying.id,
      streamIndex: targetStreamIndex,
      durationMs: next.nowPlaying.durationMs, targetSeconds, paused, forceFile, signal: attempt.signal,
      keep: (dispose) => { disposeSourceRef.current = dispose; },
      onSegmentFailure: () => {
        if (generation !== audioGenerationRef.current || failedSegmentRef.current) return;
        failedSegmentRef.current = true;
        if (!joiningRef.current) void recoverSourceRef.current?.("a stream interruption");
      },
    });
    await Promise.all([ready,
      timingObject.update({ position: targetSeconds, velocity: paused ? 0 : 1 }),
    ]).finally(() => {
      attempt.abort();
      if (preparationRef.current === attempt) preparationRef.current = null;
    });
    if (generation !== audioGenerationRef.current) return;
    audio.currentTime = targetSeconds;
    if (paused) audio.pause();
    else await audio.play();
    if (generation !== audioGenerationRef.current) return;
    attachSynchronization();
    setError(null);
    setResumeRequired(false);
  }, [attachSynchronization, audioGenerationRef, audioRef, companionStreamIndexRef, disposeSourceRef, failedSegmentRef, joinedItemIdRef, joiningRef, lastOffsetRef, lastPausedRef, offsetMs, preparationRef, prepareForSourceChange, recoverSourceRef, setError, timingObjectRef]);

  const synchronizePhonePlayback = useCallback(async (next: SessionStatus, correctPosition = false) => {
    const audio = audioRef.current;
    const timingObject = timingObjectRef.current;
    if (!next.nowPlaying || !audio || !timingObject) return;
    const generation = audioGenerationRef.current;
    const targetSeconds = headphonePositionSeconds(next, offsetMs);
    const paused = next.nowPlaying.paused || headphonePrerollMs(next, offsetMs) > 0;
    if (correctPosition) {
      detachSynchronization();
      audio.playbackRate = 1;
      if (Math.abs(audio.currentTime - targetSeconds) > (paused ? 0.004 : 0.35)) audio.currentTime = targetSeconds;
    }
    await timingObject.update({ position: targetSeconds, velocity: paused ? 0 : 1 });
    if (generation !== audioGenerationRef.current) return;
    lastPausedRef.current = paused;
    if (paused) audio.pause();
    else {
      attachSynchronization();
      await ignoreExpectedPlayAbort(audio.play());
    }
    if (generation === audioGenerationRef.current && "mediaSession" in navigator) {
      navigator.mediaSession.playbackState = paused ? "paused" : "playing";
    }
  }, [attachSynchronization, audioGenerationRef, audioRef, detachSynchronization, lastPausedRef, offsetMs, timingObjectRef]);

  const recoveryInFlightRef = useRef(false);
  const recoverPlayback = useCallback(async () => {
    if (recoveryInFlightRef.current || !audioRef.current || !timingObjectRef.current) return;
    recoveryInFlightRef.current = true;
    const target = statusRef.current;
    setRecovering(true);
    try {
      await repairAudioSession();
      const next = await fetchStatus();
      if (!next?.nowPlaying || next.sessionId !== target.sessionId || next.nowPlaying.id !== joinedItemIdRef.current) return;
      if (failedSegmentRef.current) await startAudio(next, offsetMs, companionStreamIndexRef.current, true, true);
      await synchronizePhonePlayback(next, true);
      interruptedRef.current = false;
      setResumeRequired(false);
      setError(null);
    } catch (reasonCaught) {
      if (requiresPlaybackGesture(reasonCaught)) {
        holdPlayback();
        setResumeRequired(true);
        setAnnouncement("Companion audio needs your permission to resume.");
      } else setError(reasonCaught instanceof Error ? reasonCaught.message : "Companion audio could not recover.");
    } finally {
      recoveryInFlightRef.current = false;
      setRecovering(false);
    }
  }, [audioRef, companionStreamIndexRef, failedSegmentRef, fetchStatus, holdPlayback, interruptedRef, joinedItemIdRef, offsetMs, setError, startAudio, statusRef, synchronizePhonePlayback, timingObjectRef]);
  const requireUserResume = useCallback(() => {
    holdPlayback();
    setResumeRequired(true);
    setAnnouncement("Companion audio stopped responding and needs your permission to resume.");
  }, [holdPlayback]);
  const onProgress = useCallback((reason: string) => setAnnouncement(`Companion audio recovered after ${reason}.`), []);
  const expectedToPlay = useCallback(() => !resumeRequired && headphonePrerollMs(statusRef.current, offsetMs) <= 0, [offsetMs, resumeRequired, statusRef]);
  const { requestRecovery, resetBudget } = usePlaybackWatchdog({
    joined: joined && !reconnecting, audioRef, statusRef, recoverPlayback, requireUserResume, onProgress, expectedToPlay,
  });
  useEffect(() => {
    recoverSourceRef.current = requestRecovery;
    return () => { recoverSourceRef.current = null; };
  }, [requestRecovery, recoverSourceRef]);
  useEffect(() => { if (!joined) resetBudget(); }, [joined, resetBudget]);

  useAudioInterruptionRecovery({
    joined: joined && !reconnecting, audioRef, interruptedRef, recoveryTimerRef, detachSynchronization, recoverPlayback: requestRecovery,
  });
  useVisibilityPlaybackRecovery({
    joined: joined && !reconnecting, audioRef, statusRef, timingObjectRef, detachSynchronization, recoverPlayback: requestRecovery,
  });

  useEffect(() => () => {
    releasePlayback();
    if (audioRef.current instanceof HTMLElement) audioRef.current.remove();
  }, [audioRef, releasePlayback]);

  return {
    joined,
    setJoined,
    driftMs,
    setDriftMs,
    audioRef,
    timingObjectRef,
    joinedItemIdRef,
    lastPausedRef,
    lastOffsetRef,
    joiningRef,
    startAudio,
    prepareForSourceChange,
    releasePlayback,
    holdPlayback,
    synchronizePhonePlayback,
    resumeRequired,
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
