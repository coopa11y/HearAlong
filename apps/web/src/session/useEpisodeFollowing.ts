import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { NextEpisodeBehavior, SessionStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { samePlaybackTarget } from "./playbackCommand.js";

const NEXT_EPISODE_GRACE_MS = 30_000;

interface EpisodeFollowingOptions {
  joined: boolean;
  recordHistory?: boolean;
  behavior: NextEpisodeBehavior;
  status: SessionStatus;
  offsetMs: number;
  companionStreamIndexRef: MutableRefObject<number | null>;
  joinedTargetRef: MutableRefObject<SessionStatus | null>;
  joiningRef: MutableRefObject<boolean>;
  fetchStatus: () => Promise<SessionStatus | null>;
  startAudio: (
    status: SessionStatus,
    offsetMs?: number,
    streamIndex?: number | null,
    holdPaused?: boolean,
  ) => Promise<void>;
  suspendPlayback: () => void;
  synchronizePhonePlayback: (status: SessionStatus, correctPosition?: boolean) => Promise<void>;
  leave: () => void;
  setError: (message: string | null) => void;
}

export interface EpisodeFollowingState {
  pendingStatus: SessionStatus | null;
  transitioning: boolean;
  continueFollowing: () => void;
  stopFollowing: () => void;
}

function useEpisodeTransition(options: EpisodeFollowingOptions) {
  const {
    recordHistory = false,
    offsetMs,
    companionStreamIndexRef,
    joiningRef,
    fetchStatus,
    startAudio,
    suspendPlayback,
    synchronizePhonePlayback,
    leave,
    setError,
  } = options;
  const transitionRef = useRef<SessionStatus | null>(null);
  const [transitioning, setTransitioning] = useState(false);

  const follow = useCallback(
    (next: SessionStatus, restarting = false) => {
      if (!next.nowPlaying || !next.sessionId || transitionRef.current) return;
      const itemId = next.nowPlaying.id;
      transitionRef.current = next;
      const active = () => transitionRef.current === next && joiningRef.current;
      joiningRef.current = true;
      setTransitioning(true);
      const transition = async () => {
        try {
          await startAudio(next, offsetMs, companionStreamIndexRef.current, true);
          if (!active()) return;
          const confirmed = await fetchStatus();
          if (!active()) return;
          if (!confirmed?.companionAudio.available || !samePlaybackTarget(confirmed, next)) {
            throw new Error("Primary playback changed items before companion audio was ready.");
          }
          await synchronizePhonePlayback(confirmed, true);
          if (!active()) return;
          if (!restarting && recordHistory && confirmed.sessionId)
            void setupApi.recordListening(confirmed.sessionId, itemId).catch(() => undefined);
          setError(null);
        } catch (reason) {
          if (!active()) return;
          suspendPlayback();
          setError(reason instanceof Error ? reason.message : "HearAlong could not follow the next item.");
          leave();
        } finally {
          if (transitionRef.current === next) {
            joiningRef.current = false;
            transitionRef.current = null;
            setTransitioning(false);
          }
        }
      };
      void transition();
    },
    [
      companionStreamIndexRef,
      fetchStatus,
      joiningRef,
      leave,
      offsetMs,
      recordHistory,
      setError,
      startAudio,
      suspendPlayback,
      synchronizePhonePlayback,
    ],
  );

  return { transitionRef, transitioning, setTransitioning, follow };
}

export function useEpisodeFollowing(options: EpisodeFollowingOptions): EpisodeFollowingState {
  const { joined, behavior, status, joinedTargetRef, joiningRef, suspendPlayback, leave, setError } = options;
  const { transitionRef, transitioning, setTransitioning, follow } = useEpisodeTransition(options);
  const gapTimerRef = useRef<number | null>(null);
  const waitingForNextRef = useRef(false);
  const [pendingStatus, setPendingStatus] = useState<SessionStatus | null>(null);

  const clearGapTimer = useCallback(() => {
    if (gapTimerRef.current !== null) {
      window.clearTimeout(gapTimerRef.current);
      gapTimerRef.current = null;
    }
  }, []);

  const waitForReceiver = useCallback(() => {
    setPendingStatus(null);
    if (behavior === "stop") {
      leave();
      return;
    }
    if (!waitingForNextRef.current) {
      waitingForNextRef.current = true;
      suspendPlayback();
    }
    if (gapTimerRef.current === null) {
      gapTimerRef.current = window.setTimeout(() => {
        gapTimerRef.current = null;
        leave();
      }, NEXT_EPISODE_GRACE_MS);
    }
  }, [behavior, leave, suspendPlayback]);

  const continueFollowing = useCallback(() => {
    const next = pendingStatus;
    setPendingStatus(null);
    waitingForNextRef.current = false;
    if (next) follow(next);
  }, [follow, pendingStatus]);

  const stopFollowing = useCallback(() => {
    setPendingStatus(null);
    leave();
  }, [leave]);

  useEffect(() => {
    // A synchronous leave can invalidate this render before the joined state commits.
    const target = joinedTargetRef.current;
    if (!joined || !target) {
      clearGapTimer();
      waitingForNextRef.current = false;
      transitionRef.current = null;
      setTransitioning(false);
      setPendingStatus(null);
      return;
    }
    if (status.nowPlaying && status.sessionId !== target.sessionId) {
      // A new receiver playing the same item is not a continuation.
      leave();
      return;
    }
    if (joiningRef.current) {
      if (
        transitionRef.current &&
        (!samePlaybackTarget(status, transitionRef.current) || !status.companionAudio.available)
      )
        leave();
      return;
    }

    if (!status.nowPlaying) {
      waitForReceiver();
      return;
    }

    clearGapTimer();
    const suspended = waitingForNextRef.current;
    waitingForNextRef.current = false;
    const itemId = status.nowPlaying.id;
    if (!status.companionAudio.available || !status.sessionId) {
      leave();
      return;
    }
    if (target.nowPlaying?.id === itemId) {
      if (!samePlaybackTarget(target, status)) {
        leave();
        setError("The playing edition changed. Join again to hear the current version.");
        return;
      }
      if (suspended) {
        setPendingStatus(null);
        follow(status, true);
      }
      return;
    }
    if (behavior === "stop") {
      leave();
      return;
    }

    if (behavior === "ask") {
      if (!suspended) suspendPlayback();
      waitingForNextRef.current = true;
      setPendingStatus(current => (samePlaybackTarget(current, status) ? current : status));
      return;
    }

    // The primary player owns watch progress. Confirm its position again after loading.
    follow(status);
  }, [
    behavior,
    clearGapTimer,
    follow,
    joined,
    joinedTargetRef,
    joiningRef,
    leave,
    setError,
    setTransitioning,
    status,
    suspendPlayback,
    transitionRef,
    waitForReceiver,
  ]);

  useEffect(
    () => () => {
      transitionRef.current = null;
      clearGapTimer();
    },
    [clearGapTimer, transitionRef],
  );

  return { pendingStatus, transitioning, continueFollowing, stopFollowing };
}
