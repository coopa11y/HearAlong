import { useEffect } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { headphonePositionSeconds, headphonePrerollMs } from "../media/playbackSupport.js";
import type { useCompanionAudio } from "../media/useCompanionAudio.js";
import { playbackCorrection } from "./playbackCorrection.js";

export function usePlaybackClock(status: SessionStatus, offsetMs: number, audio: ReturnType<typeof useCompanionAudio>, confirmed = true) {
  const { audioRef, joined, joinedItemIdRef: joinedItemId, joiningRef, lastOffsetRef, lastPausedRef,
    setDriftMs, synchronizePhonePlayback, timingObjectRef } = audio;
  useEffect(() => {
    if (!confirmed || !joined || !status.nowPlaying || !audioRef.current || !timingObjectRef.current) return;
    if (joiningRef.current) return;
    if (joinedItemId.current !== status.nowPlaying.id) {
      return;
    }
    const targetSeconds = headphonePositionSeconds(status, offsetMs);
    const timingObject = timingObjectRef.current;
    const currentVector = timingObject.query();
    const preroll = headphonePrerollMs(status, offsetMs);
    const paused = status.nowPlaying.paused || preroll > 0;
    const pauseChanged = lastPausedRef.current !== paused;
    const audioElement = audioRef.current;
    const offsetChanged = offsetMs !== lastOffsetRef.current;
    const correction = playbackCorrection(targetSeconds, audioElement.currentTime, currentVector.position, paused, offsetChanged);
    const waitingForAudio = audioElement.seeking || audioElement.readyState < 2 || (!paused && audioElement.paused);
    setDriftMs(waitingForAudio ? Number.POSITIVE_INFINITY : correction.driftMs);
    lastPausedRef.current = paused;
    lastOffsetRef.current = offsetMs;
    if (pauseChanged) {
      void synchronizePhonePlayback(status, true).catch(() => { /* Recovery handles browser playback interruptions. */ });
    } else {
      if (correction.seek && (!audioElement.seeking || offsetChanged)) audioElement.currentTime = targetSeconds;
      if (correction.reanchor) {
        void timingObject.update({ position: targetSeconds, velocity: paused ? 0 : 1 });
      } else if (currentVector.velocity !== 1) {
        void timingObject.update({ velocity: 1 });
      }
    }
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = paused ? "paused" : "playing";
      try {
        const duration = status.nowPlaying.durationMs / 1_000;
        navigator.mediaSession.setPositionState(duration > 0 ? {
          duration,
          playbackRate: 1,
          position: Math.min(targetSeconds, duration),
        } : undefined);
      } catch {
        // Older WebKit builds expose Media Session without position support.
      }
    }
    if (preroll > 0) {
      const resume = window.setTimeout(() => {
        void synchronizePhonePlayback(status, true).catch(() => { /* Recovery can retry browser playback. */ });
      }, Math.ceil(preroll) + 1);
      return () => window.clearTimeout(resume);
    }
  }, [audioRef, confirmed, joined, joinedItemId, joiningRef, lastOffsetRef, lastPausedRef, offsetMs, setDriftMs, status, synchronizePhonePlayback, timingObjectRef]);
}
