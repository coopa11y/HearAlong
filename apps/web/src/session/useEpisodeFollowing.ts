import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import type { NextEpisodeBehavior, SessionStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";

const NEXT_EPISODE_GRACE_MS = 30_000;

interface EpisodeFollowingOptions {
  joined: boolean;
  recordHistory?: boolean;
  behavior: NextEpisodeBehavior;
  status: SessionStatus;
  offsetMs: number;
  companionStreamIndexRef: MutableRefObject<number | null>;
  joinedItemIdRef: MutableRefObject<string | null>;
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
  continueFollowing: () => void;
  stopFollowing: () => void;
}

export function useEpisodeFollowing(options: EpisodeFollowingOptions): EpisodeFollowingState {
  const {
    joined, recordHistory = false, behavior, status, offsetMs, companionStreamIndexRef,
    joinedItemIdRef, joiningRef, fetchStatus, startAudio, suspendPlayback,
    synchronizePhonePlayback, leave, setError,
  } = options;
  const transitionItemIdRef = useRef<string | null>(null);
  const gapTimerRef = useRef<number | null>(null);
  const waitingForNextRef = useRef(false);
  const [pendingStatus, setPendingStatus] = useState<SessionStatus | null>(null);

  const clearGapTimer = useCallback(() => {
    if (gapTimerRef.current !== null) {
      window.clearTimeout(gapTimerRef.current);
      gapTimerRef.current = null;
    }
  }, []);

  const follow = useCallback((next: SessionStatus) => {
    if (!next.nowPlaying || !next.sessionId || transitionItemIdRef.current === next.nowPlaying.id) return;
    const itemId = next.nowPlaying.id;
    transitionItemIdRef.current = itemId;
    joiningRef.current = true;
    const transition = async () => {
      try {
        await startAudio(
          next,
          offsetMs,
          companionStreamIndexRef.current,
          true,
        );
        const confirmed = await fetchStatus();
        if (!confirmed?.nowPlaying || confirmed.nowPlaying.id !== itemId) {
          throw new Error("Primary playback changed items before companion audio was ready.");
        }
        await synchronizePhonePlayback(confirmed, true);
        if (recordHistory && confirmed.sessionId) void setupApi.recordListening(confirmed.sessionId, itemId).catch(() => undefined);
        setError(null);
      } catch (reason) {
        suspendPlayback();
        setError(reason instanceof Error ? reason.message : "HearAlong could not follow the next item.");
        leave();
      } finally {
        joiningRef.current = false;
        transitionItemIdRef.current = null;
      }
    };
    void transition();
  }, [companionStreamIndexRef, fetchStatus, joiningRef, leave, offsetMs, recordHistory, setError, startAudio, suspendPlayback, synchronizePhonePlayback]);

  const continueFollowing = useCallback(() => {
    const next = pendingStatus;
    setPendingStatus(null);
    if (next) follow(next);
  }, [follow, pendingStatus]);

  const stopFollowing = useCallback(() => {
    setPendingStatus(null);
    leave();
  }, [leave]);

  useEffect(() => {
    if (!joined) {
      clearGapTimer();
      waitingForNextRef.current = false;
      transitionItemIdRef.current = null;
      setPendingStatus(null);
      return;
    }
    if (joiningRef.current) return;

    if (!status.nowPlaying) {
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
      return;
    }

    clearGapTimer();
    waitingForNextRef.current = false;
    const itemId = status.nowPlaying.id;
    if (joinedItemIdRef.current === itemId || transitionItemIdRef.current === itemId) return;
    if (behavior === "stop") {
      leave();
      return;
    }
    if (!status.companionAudio.available || !status.sessionId) {
      setError(status.companionAudio.reason ?? "The next item does not have companion audio.");
      leave();
      return;
    }

    if (behavior === "ask") {
      suspendPlayback();
      setPendingStatus((current) => current?.nowPlaying?.id === itemId ? current : status);
      return;
    }

    // The native Emby session owns watch progress. Following reads that session
    // again and seeds the new episode from its paused state and resume position.
    follow(status);
  }, [
    behavior, clearGapTimer, follow, joined, joinedItemIdRef, joiningRef, leave,
    setError, status, suspendPlayback,
  ]);

  useEffect(() => () => clearGapTimer(), [clearGapTimer]);

  return { pendingStatus, continueFollowing, stopFollowing };
}
