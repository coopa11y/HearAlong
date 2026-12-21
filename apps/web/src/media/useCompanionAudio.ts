import { useCallback, useEffect, useState } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { TimingObject } from "timing-object";
import { loadCompanionSource } from "./companionSource.js";
import {
  ensurePageAudio,
  ignoreExpectedPlayAbort,
  headphonePositionSeconds,
  headphonePrerollMs,
  repairAudioSession,
  requiresPlaybackGesture,
  setAudioSessionType,
} from "./playbackSupport.js";
import { useAudioInterruptionRecovery, usePlaybackWatchdog, useVisibilityPlaybackRecovery } from "./usePlaybackLifecycle.js";
import { useCompanionAudioResources } from "./useCompanionAudioResources.js";
import { audioStreamLabel } from "../components/audioStreamLabels.js";
import { samePlaybackTarget } from "../session/playbackCommand.js";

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

function publishAudioTrack(next: SessionStatus, targetStreamIndex: number | null, paused: boolean) {
  if (!next.nowPlaying) return;
  if ("mediaSession" in navigator) {
    if (typeof MediaMetadata !== "undefined") {
      const selected = next.companionAudio.streams.find(stream => stream.index === targetStreamIndex);
      navigator.mediaSession.metadata = new MediaMetadata({
        title: next.nowPlaying.subtitle ?? next.nowPlaying.title,
        artist: next.nowPlaying.seriesName ?? "HearAlong",
        album: selected ? audioStreamLabel(selected) : next.companionAudio.streamTitle ?? "Companion audio",
        artwork: [
          { src: "/hearalong-192.png", sizes: "192x192", type: "image/png" },
          { src: "/hearalong-512.png", sizes: "512x512", type: "image/png" },
        ],
      });
    }
    navigator.mediaSession.playbackState = paused ? "paused" : "playing";
  }
}

export function useCompanionAudio(options: CompanionAudioOptions) {
  const { offsetMs, companionStreamIndexRef, statusRef, fetchStatus, setError, reconnecting } = options;
  const [joined, setJoined] = useState(false);
  const {
    audioRef, timingObjectRef, audioGenerationRef, preparationRef,
    disposeSourceRef, failedSegmentRef, recoverSourceRef,
    joinedItemIdRef, lastPausedRef, lastOffsetRef, interruptedRef,
    recoveryTimerRef, joiningRef,
    driftMs, setDriftMs, progressSampleRef, sourceIndexRef, recoveryInFlightRef,
    resumeRequired, setResumeRequired, announcement, setAnnouncement, recovering, setRecovering,
    detachSynchronization, attachSynchronization, resetPlayback, cancelRecovery, prepareForSourceChange, releasePlayback, holdPlayback,
  } = useCompanionAudioResources(offsetMs);

  const startAudio = useCallback(async (
    next: SessionStatus,
    targetOffsetMs = offsetMs,
    targetStreamIndex = companionStreamIndexRef.current,
    holdPaused = false,
    forceFile = false,
  ) => {
    if (!next.sessionId || !next.nowPlaying || !next.companionAudio.available) return;
    if (!forceFile) cancelRecovery();
    resetPlayback(false);
    sourceIndexRef.current = targetStreamIndex;
    const attempt = new AbortController();
    preparationRef.current = attempt;
    const generation = audioGenerationRef.current;
    const targetSeconds = headphonePositionSeconds(next, targetOffsetMs);
    const paused = next.nowPlaying.paused || holdPaused || headphonePrerollMs(next, targetOffsetMs) > 0;
    const audio = ensurePageAudio(audioRef);
    Object.assign(audio, { preload: "auto", autoplay: true, muted: false, volume: 1 });
    joinedItemIdRef.current = next.nowPlaying.id;

    setAudioSessionType("playback");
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
    publishAudioTrack(next, targetStreamIndex, paused);
    attachSynchronization();
    setError(null);
    setResumeRequired(false);
  }, [attachSynchronization, audioGenerationRef, audioRef, cancelRecovery, companionStreamIndexRef, disposeSourceRef, failedSegmentRef, joinedItemIdRef, joiningRef, lastOffsetRef, lastPausedRef, offsetMs, preparationRef, resetPlayback, recoverSourceRef, setError, setResumeRequired, sourceIndexRef, timingObjectRef]);

  const synchronizePhonePlayback = useCallback(async (next: SessionStatus, correctPosition = false) => {
    const audio = audioRef.current;
    const timingObject = timingObjectRef.current;
    if (!next.nowPlaying || !audio || !timingObject || !samePlaybackTarget(statusRef.current, next)) return;
    const generation = audioGenerationRef.current;
    const targetSeconds = headphonePositionSeconds(next, offsetMs);
    const paused = next.nowPlaying.paused || headphonePrerollMs(next, offsetMs) > 0;
    if (correctPosition) {
      detachSynchronization();
      audio.playbackRate = 1;
      if (Math.abs(audio.currentTime - targetSeconds) > (paused ? 0.004 : 0.35)) audio.currentTime = targetSeconds;
    }
    await timingObject.update({ position: targetSeconds, velocity: paused ? 0 : 1 });
    if (generation !== audioGenerationRef.current || !samePlaybackTarget(statusRef.current, next)
      || !statusRef.current.companionAudio.available) return;
    lastPausedRef.current = paused;
    if (paused) audio.pause();
    else {
      attachSynchronization();
      try {
        await ignoreExpectedPlayAbort(audio.play());
      } catch (reason) {
        // A delayed play() rejection belongs only to the source that requested it.
        if (generation === audioGenerationRef.current) throw reason;
        return;
      }
    }
    if (generation === audioGenerationRef.current && "mediaSession" in navigator) {
      navigator.mediaSession.playbackState = paused ? "paused" : "playing";
    }
  }, [attachSynchronization, audioGenerationRef, audioRef, detachSynchronization, lastPausedRef, offsetMs, statusRef, timingObjectRef]);

  const recoverPlayback = useCallback(async () => {
    if (joiningRef.current || recoveryInFlightRef.current || !audioRef.current || !timingObjectRef.current) return;
    const operation = new AbortController();
    recoveryInFlightRef.current = operation;
    const target = statusRef.current;
    setRecovering(true);
    try {
      await repairAudioSession(operation.signal);
      if (operation.signal.aborted) return;
      const next = await fetchStatus();
      if (operation.signal.aborted || !next?.nowPlaying || !next.companionAudio.available || next.sessionId !== target.sessionId || next.nowPlaying.id !== joinedItemIdRef.current) return;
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
  }, [audioRef, companionStreamIndexRef, failedSegmentRef, fetchStatus, holdPlayback, interruptedRef, joinedItemIdRef, joiningRef, offsetMs, setError, startAudio, statusRef, synchronizePhonePlayback, timingObjectRef, recoveryInFlightRef, setRecovering, setResumeRequired, setAnnouncement]);
  const requireUserResume = useCallback(() => {
    if (!timingObjectRef.current || joiningRef.current) return;
    holdPlayback();
    setResumeRequired(true);
    setAnnouncement("Companion audio stopped responding and needs your permission to resume.");
  }, [holdPlayback, joiningRef, timingObjectRef, setResumeRequired, setAnnouncement]);
  const onProgress = useCallback((reason: string) => setAnnouncement(`Companion audio recovered after ${reason}.`), [setAnnouncement]);
  const expectedToPlay = useCallback(() => !joiningRef.current && Boolean(timingObjectRef.current) && !resumeRequired
    && headphonePrerollMs(statusRef.current, offsetMs) <= 0, [joiningRef, offsetMs, resumeRequired, statusRef, timingObjectRef]);
  const { requestRecovery, resetBudget } = usePlaybackWatchdog({
    joined: joined && !reconnecting, audioRef, statusRef, recoverPlayback, requireUserResume, onProgress, expectedToPlay,
  });
  useEffect(() => {
    recoverSourceRef.current = requestRecovery;
    return () => { recoverSourceRef.current = null; };
  }, [requestRecovery, recoverSourceRef]);
  useEffect(() => { if (!joined) resetBudget(); }, [joined, resetBudget]);

  const interrupted = useAudioInterruptionRecovery({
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
    sourceIndexRef,
    progressSampleRef,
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
