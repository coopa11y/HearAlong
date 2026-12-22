import { useCallback } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { controlSession, TelevisionCommandError } from "../api/hearAlongApi.js";
import { requiresPlaybackGesture } from "../media/playbackSupport.js";
import type { useCompanionAudio } from "../media/useCompanionAudio.js";
import { useMediaSessionControls } from "../media/usePlaybackLifecycle.js";
import { samePlaybackTarget, waitForPlaybackState } from "./playbackCommand.js";
import type { useSessionStatus } from "./useSessionStatus.js";

type Controls = {
  session: Pick<ReturnType<typeof useSessionStatus>, "statusRef" | "fetchStatus">;
  audio: Pick<
    ReturnType<typeof useCompanionAudio>,
    "audioRef" | "joiningRef" | "synchronizePhonePlayback" | "requireUserResume"
  >;
  enabled: boolean;
  beginCommand: (target: SessionStatus) => () => boolean;
  setError: (message: string | null) => void;
  leave: () => void;
};

/** Keep on-screen and lock-screen commands on the same confirmation path. */
export function useTelevisionControls({ session, audio, enabled, beginCommand, setError, leave }: Controls) {
  const { statusRef, fetchStatus } = session;
  const { audioRef, joiningRef, synchronizePhonePlayback, requireUserResume } = audio;
  const control = useCallback(
    async (command: "pause" | "unpause") => {
      const target = statusRef.current;
      if (!enabled || joiningRef.current || !target.sessionId || !target.nowPlaying) return;
      if (!target.playbackTarget) {
        setError("Refresh HearAlong and check the current title before controlling the TV.");
        return;
      }
      const current = beginCommand(target);
      const active = () => current() && !joiningRef.current && statusRef.current.companionAudio.available;
      setError(null);
      if (command === "pause") audioRef.current?.pause();

      let failure: string | null = null;
      let sample: SessionStatus | null;
      try {
        await controlSession(target.sessionId, { command, playbackTarget: target.playbackTarget });
        sample = await waitForPlaybackState(target, command === "pause", fetchStatus, active);
        if (!sample) failure = "The media server did not confirm the change. Check the TV before using its remote.";
      } catch (reason) {
        failure =
          (reason instanceof DOMException || reason instanceof Error) && reason.name === "TimeoutError"
            ? "The TV command timed out. Check the TV before trying again."
            : reason instanceof TelevisionCommandError
              ? reason.message
              : "The TV command could not be confirmed. Check your network and the TV before trying again.";
        sample = null;
      }
      if (!active()) return;
      if (failure) {
        setError(failure);
        // Undo an optimistic local pause only after verifying the same receiver.
        sample = await fetchStatus();
      }
      if (!active() || !sample?.companionAudio.available || !samePlaybackTarget(sample, target)) return;
      try {
        await synchronizePhonePlayback(sample, Boolean(failure) || command === "unpause");
      } catch (reason) {
        if (!active()) return;
        if (requiresPlaybackGesture(reason)) requireUserResume();
        else setError(reason instanceof Error ? reason.message : "Companion audio could not recover.");
      }
    },
    [
      audioRef,
      beginCommand,
      enabled,
      fetchStatus,
      joiningRef,
      requireUserResume,
      setError,
      statusRef,
      synchronizePhonePlayback,
    ],
  );

  useMediaSessionControls(enabled, control, leave);
  return useCallback(() => control(statusRef.current.nowPlaying?.paused ? "unpause" : "pause"), [control, statusRef]);
}
