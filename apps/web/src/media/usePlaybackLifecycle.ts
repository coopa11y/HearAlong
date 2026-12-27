import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { SessionStatus } from "@hearalong/shared";
import type { ITimingObject } from "timing-object";
import { audioSession, setAudioSessionType } from "./playbackSupport.js";

export function useMediaSessionControls(
  active: boolean,
  controlPlayback: (command: "pause" | "unpause") => Promise<void>,
  stopPlayback: () => void,
): void {
  useEffect(() => {
    if (!active || !("mediaSession" in navigator)) return;
    const actions: Array<[MediaSessionAction, MediaSessionActionHandler]> = [
      ["pause", () => void controlPlayback("pause")],
      ["play", () => void controlPlayback("unpause")],
      ["stop", stopPlayback],
    ];
    for (const [action, handler] of actions) {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {
        // Media Session actions vary by browser and operating system.
      }
    }
    return () => {
      for (const [action] of actions) {
        try {
          navigator.mediaSession.setActionHandler(action, null);
        } catch {
          // Ignore unsupported actions during cleanup as well.
        }
      }
    };
  }, [active, controlPlayback, stopPlayback]);
}

interface InterruptionRecoveryOptions {
  joined: boolean;
  audioRef: RefObject<HTMLAudioElement | null>;
  interruptedRef: RefObject<boolean>;
  recoveryTimerRef: RefObject<number | null>;
  detachSynchronization: () => void;
  recoverPlayback: (reason: string) => Promise<void>;
}

export function useAudioInterruptionRecovery(options: InterruptionRecoveryOptions): boolean {
  const [interrupted, setInterrupted] = useState(false);
  const { joined, audioRef, interruptedRef, recoveryTimerRef, detachSynchronization, recoverPlayback } = options;

  useEffect(() => {
    if (!joined) {
      setInterrupted(false);
      return;
    }
    const session = audioSession();
    if (!session?.addEventListener) return;
    const handleStateChange = () => {
      if (recoveryTimerRef.current !== null) {
        window.clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
      }
      if (session.state === "interrupted" || session.state === "inactive") {
        setInterrupted(true);
        interruptedRef.current = true;
        detachSynchronization();
        if (audioRef.current) audioRef.current.playbackRate = 1;
        return;
      }
      if (session.state === "active" && interruptedRef.current) {
        setInterrupted(false);
        recoveryTimerRef.current = window.setTimeout(() => {
          recoveryTimerRef.current = null;
          if (session.state !== "interrupted") void recoverPlayback("audio interruption");
        }, 1_500);
      }
    };
    session.addEventListener("statechange", handleStateChange);
    return () => {
      session.removeEventListener("statechange", handleStateChange);
      if (recoveryTimerRef.current !== null) {
        window.clearTimeout(recoveryTimerRef.current);
        recoveryTimerRef.current = null;
      }
    };
  }, [audioRef, detachSynchronization, interruptedRef, joined, recoverPlayback, recoveryTimerRef]);
  return interrupted;
}

interface VisibilityRecoveryOptions {
  joined: boolean;
  audioRef: RefObject<HTMLAudioElement | null>;
  statusRef: RefObject<SessionStatus>;
  timingObjectRef: RefObject<ITimingObject | null>;
  detachSynchronization: () => void;
  recoverPlayback: (reason: string) => Promise<void>;
}

export function useVisibilityPlaybackRecovery(options: VisibilityRecoveryOptions): void {
  const { joined, audioRef, statusRef, timingObjectRef, detachSynchronization, recoverPlayback } = options;

  useEffect(() => {
    const prepareForBackground = () => {
      const audio = audioRef.current;
      if (!joined || !audio) return;
      setAudioSessionType("playback");
      detachSynchronization();
      audio.playbackRate = 1;
      const timingObject = timingObjectRef.current;
      if (timingObject) {
        void timingObject.update({
          position: audio.currentTime,
          velocity: statusRef.current.nowPlaying?.paused ? 0 : 1,
        });
      }
    };
    const restoreAfterForeground = () => {
      if (!joined || document.visibilityState === "hidden") return;
      if (audioSession()?.state === "interrupted") return;
      void recoverPlayback("returning to HearAlong");
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") prepareForBackground();
      else restoreAfterForeground();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", prepareForBackground);
    window.addEventListener("pageshow", restoreAfterForeground);
    window.addEventListener("focus", restoreAfterForeground);
    window.addEventListener("online", restoreAfterForeground);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", prepareForBackground);
      window.removeEventListener("pageshow", restoreAfterForeground);
      window.removeEventListener("focus", restoreAfterForeground);
      window.removeEventListener("online", restoreAfterForeground);
    };
  }, [audioRef, detachSynchronization, joined, recoverPlayback, statusRef, timingObjectRef]);
}

interface WatchdogOptions {
  joined: boolean;
  audioRef: RefObject<HTMLAudioElement | null>;
  statusRef: RefObject<SessionStatus>;
  recoverPlayback: (reason: string) => Promise<void>;
  requireUserResume: () => void;
  onProgress?: (reason: string) => void;
  expectedToPlay?: () => boolean;
}

function canRecover(
  status: SessionStatus,
  expectedToPlay: WatchdogOptions["expectedToPlay"],
  attempt: { pending: boolean; blocked: boolean },
): boolean {
  if (!status.nowPlaying || status.nowPlaying.paused) return false;
  return expectedToPlay?.() !== false && !attempt.pending && !attempt.blocked;
}

const WATCHDOG_INTERVAL_MS = 1_000;
const FROZEN_AUDIO_THRESHOLD_MS = 3_000;

export function usePlaybackWatchdog({
  joined,
  audioRef,
  statusRef,
  recoverPlayback,
  requireUserResume,
  onProgress,
  expectedToPlay,
}: WatchdogOptions) {
  const budget = useRef({ item: "", attempts: 0, blocked: false, pending: false, reason: "" });
  const currentBudget = useCallback(() => {
    const status = statusRef.current;
    const key = JSON.stringify([status.sessionId, status.nowPlaying?.id, status.nowPlaying?.paused]);
    if (budget.current.item !== key)
      budget.current = { item: key, attempts: 0, blocked: false, pending: false, reason: "" };
    return budget.current;
  }, [statusRef]);
  const resetBudget = useCallback(
    (reason = "") => {
      budget.current = { item: currentBudget().item, attempts: 0, blocked: false, pending: false, reason };
    },
    [currentBudget],
  );
  const requestRecovery = useCallback(
    async (reason: string) => {
      const attempt = currentBudget();
      if (!canRecover(statusRef.current, expectedToPlay, attempt)) return;
      if (attempt.attempts >= 2) {
        attempt.blocked = true;
        requireUserResume();
        return;
      }
      attempt.attempts += 1;
      attempt.pending = true;
      attempt.reason = reason;
      try {
        await recoverPlayback(reason);
      } finally {
        attempt.pending = false;
      }
    },
    [currentBudget, expectedToPlay, recoverPlayback, requireUserResume, statusRef],
  );

  useEffect(() => {
    if (!joined) return;
    let lastMediaTime = audioRef.current?.currentTime ?? 0;
    let lastProgressAt = performance.now();
    let sampledAt = lastProgressAt;
    let lastBudget = currentBudget();
    const resetBaseline = () => {
      lastProgressAt = sampledAt = performance.now();
      lastMediaTime = audioRef.current?.currentTime ?? 0;
    };
    const checkProgress = () => {
      const audio = audioRef.current;
      const current = currentBudget();
      if (lastBudget !== current) {
        lastBudget = current;
        resetBaseline();
      }
      if (!audio || !canRecover(statusRef.current, expectedToPlay, current)) {
        resetBaseline();
        return;
      }
      const now = performance.now();
      const elapsed = (now - sampledAt) / 1000;
      const delta = audio.currentTime - lastMediaTime;
      lastMediaTime = audio.currentTime;
      sampledAt = now;
      if (!audio.paused && !audio.seeking && delta > 0.05 && delta <= elapsed * 1.75 + 0.1) {
        if (current.reason) onProgress?.(current.reason);
        current.reason = "";
        current.attempts = 0;
        lastProgressAt = now;
        return;
      }
      if (now - lastProgressAt >= FROZEN_AUDIO_THRESHOLD_MS) {
        void requestRecovery("frozen companion audio").finally(resetBaseline);
      }
    };
    const timer = window.setInterval(checkProgress, WATCHDOG_INTERVAL_MS);
    const audio = audioRef.current;
    const requestEventRecovery = () => {
      void requestRecovery("media playback failure").finally(resetBaseline);
    };
    audio?.addEventListener("error", requestEventRecovery);
    audio?.addEventListener("stalled", requestEventRecovery);
    return () => {
      window.clearInterval(timer);
      audio?.removeEventListener("error", requestEventRecovery);
      audio?.removeEventListener("stalled", requestEventRecovery);
    };
  }, [audioRef, currentBudget, expectedToPlay, joined, onProgress, requestRecovery, statusRef]);
  return { requestRecovery, resetBudget };
}
