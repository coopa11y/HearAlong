import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import type { useCompanionAudio } from "../media/useCompanionAudio.js";
import { headphoneSourceIssue, samePlaybackTarget } from "./playbackCommand.js";
import type { useSessionStatus } from "./useSessionStatus.js";

/** Keep a join tentative until the same playback target confirms the audio load. */
export function usePlaybackJoin(
  session: ReturnType<typeof useSessionStatus>,
  audio: ReturnType<typeof useCompanionAudio>,
  offsetMs: number,
  recordHistory: boolean,
  setError: (message: string | null) => void,
) {
  const { statusRef, fetchStatus, companionForJoin, reconnecting } = session;
  const { joiningRef, setJoined, startAudio, releasePlayback, synchronizePhonePlayback } = audio;
  const [connecting, setConnecting] = useState(false);
  const commandGeneration = useRef(0);
  const joinTarget = useRef<SessionStatus | null>(null);
  const beginCommand = useCallback(
    (target: SessionStatus) => {
      const generation = ++commandGeneration.current;
      return () => commandGeneration.current === generation && samePlaybackTarget(statusRef.current, target);
    },
    [statusRef],
  );

  const join = useCallback(async () => {
    const next = statusRef.current;
    if (reconnecting || joiningRef.current || !next.sessionId || !next.nowPlaying || !next.companionAudio.available)
      return;
    const active = beginCommand(next);
    setError(null);
    const generation = commandGeneration.current;
    joiningRef.current = true;
    joinTarget.current = next;
    setConnecting(true);
    try {
      const selected = companionForJoin() ?? next.companionAudio.streamIndex;
      await startAudio(next, offsetMs, selected, true);
      if (!active()) throw new Error("Primary playback changed while headphone audio was starting.");
      const confirmed = await fetchStatus();
      if (!active() || !confirmed?.companionAudio.available || !samePlaybackTarget(confirmed, next)) {
        throw new Error("The media server did not confirm the television playback state.");
      }
      const sourceIssue = headphoneSourceIssue(next, confirmed, selected);
      if (sourceIssue) throw new Error(sourceIssue);
      await synchronizePhonePlayback(confirmed, true);
      if (!active()) throw new Error("Primary playback changed while headphone audio was starting.");
      // Only expose playback controls once they can accept commands.
      setJoined(true);
      if (recordHistory) void setupApi.recordListening(next.sessionId, next.nowPlaying.id).catch(() => undefined);
    } catch (reason) {
      if (commandGeneration.current !== generation) return;
      releasePlayback();
      setJoined(false);
      setError(reason instanceof Error ? reason.message : "The phone could not start companion audio.");
    } finally {
      if (commandGeneration.current === generation) {
        joinTarget.current = null;
        joiningRef.current = false;
        setConnecting(false);
      }
    }
  }, [
    recordHistory,
    beginCommand,
    companionForJoin,
    fetchStatus,
    joiningRef,
    offsetMs,
    reconnecting,
    releasePlayback,
    setError,
    setJoined,
    startAudio,
    statusRef,
    synchronizePhonePlayback,
  ]);

  useEffect(
    () => () => {
      commandGeneration.current += 1;
    },
    [],
  );

  const leave = useCallback(() => {
    commandGeneration.current += 1;
    joinTarget.current = null;
    joiningRef.current = false;
    setConnecting(false);
    releasePlayback();
    setJoined(false);
  }, [joiningRef, releasePlayback, setJoined]);

  return { join, leave, connecting, joinTarget, beginCommand };
}
