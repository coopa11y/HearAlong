import { useCallback, useState, type RefObject } from "react";
import type { SessionStatus } from "@hearalong/shared";

const actionTarget = (status: SessionStatus) => JSON.stringify([status.sessionId, status.nowPlaying?.id]);

export function usePlaybackActionErrors(status: SessionStatus, statusRef: RefObject<SessionStatus>, connectionError: string | null) {
  const [failure, setFailure] = useState<{ message: string; target: string; scope: "playback" | "tracks" } | null>(null);
  const current = failure?.target === actionTarget(status) ? failure : null;
  const store = useCallback((scope: "playback" | "tracks", message: string | null) => {
    const target = actionTarget(statusRef.current);
    setFailure(previous => message ? { message, target, scope } : previous?.scope === scope ? null : previous);
  }, [statusRef]);
  const setError = useCallback((message: string | null) => store("playback", message), [store]);
  const setTrackError = useCallback((message: string | null) => store("tracks", message), [store]);
  const clearTrackError = useCallback(() => setTrackError(null), [setTrackError]);
  return {
    error: current?.scope === "tracks" ? connectionError : current?.message ?? connectionError,
    dialogError: current?.message ?? connectionError, setError, setTrackError, clearTrackError,
  };
}
