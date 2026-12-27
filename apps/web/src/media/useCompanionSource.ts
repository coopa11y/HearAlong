import { useCallback, type RefObject } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { TimingObject } from "timing-object";
import { loadCompanionSource } from "./companionSource.js";
import {
  ensurePageAudio,
  ignoreExpectedPlayAbort,
  headphonePositionSeconds,
  headphonePrerollMs,
  setAudioSessionType,
} from "./playbackSupport.js";
import type { useCompanionAudioResources } from "./useCompanionAudioResources.js";
import { audioStreamLabel } from "../components/audioStreamLabels.js";
import { samePlaybackTarget } from "../session/playbackCommand.js";

type AudioResources = ReturnType<typeof useCompanionAudioResources>;

function publishAudioTrack(next: SessionStatus, targetStreamIndex: number | null, paused: boolean) {
  if (!next.nowPlaying) return;
  if ("mediaSession" in navigator) {
    if (typeof MediaMetadata !== "undefined") {
      const selected = next.companionAudio.streams.find(stream => stream.index === targetStreamIndex);
      navigator.mediaSession.metadata = new MediaMetadata({
        title: next.nowPlaying.subtitle ?? next.nowPlaying.title,
        artist: next.nowPlaying.seriesName ?? "HearAlong",
        album: selected ? audioStreamLabel(selected) : (next.companionAudio.streamTitle ?? "Companion audio"),
        artwork: [
          { src: "/hearalong-192.png", sizes: "192x192", type: "image/png" },
          { src: "/hearalong-512.png", sizes: "512x512", type: "image/png" },
        ],
      });
    }
    navigator.mediaSession.playbackState = paused ? "paused" : "playing";
  }
}

export function useCompanionSource(
  resources: AudioResources,
  offsetMs: number,
  companionStreamIndexRef: RefObject<number | null>,
  setError: (message: string | null) => void,
) {
  const {
    audioRef,
    timingObjectRef,
    audioGenerationRef,
    preparationRef,
    sourceIndexRef,
    disposeSourceRef,
    failedSegmentRef,
    recoverSourceRef,
    setResumeRequired,
    joinedTargetRef,
    lastPausedRef,
    lastOffsetRef,
    joiningRef,
    attachSynchronization,
    resetPlayback,
    cancelRecovery,
  } = resources;

  return useCallback(
    async (
      next: SessionStatus,
      targetOffsetMs = offsetMs,
      targetStreamIndex = companionStreamIndexRef.current,
      holdPaused = false,
      forceFile = false,
    ) => {
      if (!next.sessionId || !next.nowPlaying || !next.companionAudio.available) return;
      if (!forceFile) cancelRecovery();
      resetPlayback(false);
      const selected = targetStreamIndex ?? next.companionAudio.streamIndex;
      sourceIndexRef.current = selected;
      const attempt = new AbortController();
      preparationRef.current = attempt;
      const generation = audioGenerationRef.current;
      const targetSeconds = headphonePositionSeconds(next, targetOffsetMs);
      const paused = next.nowPlaying.paused || holdPaused || headphonePrerollMs(next, targetOffsetMs) > 0;
      const audio = ensurePageAudio(audioRef);
      Object.assign(audio, { preload: "auto", autoplay: true, muted: false, volume: 1 });
      joinedTargetRef.current = next;

      setAudioSessionType("playback");
      const timingObject = new TimingObject();
      timingObjectRef.current = timingObject;
      lastPausedRef.current = paused;
      lastOffsetRef.current = targetOffsetMs;
      const ready = loadCompanionSource(audio, {
        sessionId: next.sessionId,
        itemId: next.nowPlaying.id,
        playbackTarget: next.playbackTarget,
        streamIndex: selected,
        generation: next.companionAudio.streams.find(track => track.index === selected)?.generation,
        durationMs: next.nowPlaying.durationMs,
        targetSeconds,
        paused,
        forceFile,
        signal: attempt.signal,
        keep: dispose => {
          disposeSourceRef.current = dispose;
        },
        onSegmentFailure: () => {
          if (generation !== audioGenerationRef.current || failedSegmentRef.current) return;
          failedSegmentRef.current = true;
          if (!joiningRef.current) void recoverSourceRef.current?.("a stream interruption");
        },
      });
      await Promise.all([ready, timingObject.update({ position: targetSeconds, velocity: paused ? 0 : 1 })]).finally(
        () => {
          attempt.abort();
          if (preparationRef.current === attempt) preparationRef.current = null;
        },
      );
      if (generation !== audioGenerationRef.current) return;
      audio.currentTime = targetSeconds;
      if (paused) audio.pause();
      else await audio.play();
      if (generation !== audioGenerationRef.current) return;
      publishAudioTrack(next, targetStreamIndex, paused);
      attachSynchronization();
      setError(null);
      setResumeRequired(false);
    },
    [
      attachSynchronization,
      audioGenerationRef,
      audioRef,
      cancelRecovery,
      companionStreamIndexRef,
      disposeSourceRef,
      failedSegmentRef,
      joinedTargetRef,
      joiningRef,
      lastOffsetRef,
      lastPausedRef,
      offsetMs,
      preparationRef,
      resetPlayback,
      recoverSourceRef,
      setError,
      setResumeRequired,
      sourceIndexRef,
      timingObjectRef,
    ],
  );
}

export function useSynchronizePlayback(
  resources: AudioResources,
  offsetMs: number,
  statusRef: RefObject<SessionStatus>,
) {
  const {
    audioRef,
    timingObjectRef,
    audioGenerationRef,
    detachSynchronization,
    attachSynchronization,
    joinedTargetRef,
    lastPausedRef,
  } = resources;
  return useCallback(
    async (next: SessionStatus, correctPosition = false) => {
      const audio = audioRef.current;
      const timingObject = timingObjectRef.current;
      if (
        !next.nowPlaying ||
        !audio ||
        !timingObject ||
        !samePlaybackTarget(statusRef.current, next) ||
        !samePlaybackTarget(joinedTargetRef.current, next)
      )
        return;
      const generation = audioGenerationRef.current;
      const targetSeconds = headphonePositionSeconds(next, offsetMs);
      const paused = next.nowPlaying.paused || headphonePrerollMs(next, offsetMs) > 0;
      if (correctPosition) {
        detachSynchronization();
        audio.playbackRate = 1;
        if (Math.abs(audio.currentTime - targetSeconds) > (paused ? 0.004 : 0.35)) audio.currentTime = targetSeconds;
      }
      await timingObject.update({ position: targetSeconds, velocity: paused ? 0 : 1 });
      if (
        generation !== audioGenerationRef.current ||
        !samePlaybackTarget(statusRef.current, next) ||
        !statusRef.current.companionAudio.available
      )
        return;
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
    },
    [
      attachSynchronization,
      audioGenerationRef,
      audioRef,
      detachSynchronization,
      joinedTargetRef,
      lastPausedRef,
      offsetMs,
      statusRef,
      timingObjectRef,
    ],
  );
}
