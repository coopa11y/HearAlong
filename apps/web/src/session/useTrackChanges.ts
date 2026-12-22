import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { prepareTelevisionAudio } from "../api/hearAlongApi.js";
import type { useCompanionAudio } from "../media/useCompanionAudio.js";
import type { useSessionStatus } from "./useSessionStatus.js";
import { samePlaybackTarget, waitForPlaybackState } from "./playbackCommand.js";

interface TrackControls {
  session: ReturnType<typeof useSessionStatus>;
  audio: ReturnType<typeof useCompanionAudio>;
  canControl: boolean;
  offsetMs: number;
  setTrackError: (error: string | null) => void;
  setError: (error: string | null) => void;
  leave: () => void;
}

export function useTrackChanges({
  session,
  audio,
  canControl,
  offsetMs,
  setTrackError,
  setError,
  leave,
}: TrackControls) {
  const { fetchStatus, status, statusRef, chooseCompanionStream, companionStreamIndexRef } = session;
  const { joined, joiningRef, startAudio, synchronizePhonePlayback } = audio;
  const [changingTrack, setChangingTrack] = useState<"TV" | "headphone" | null>(null);
  const operation = useRef<{ target: SessionStatus } | null>(null);
  const cancel = useCallback(() => {
    if (!operation.current) return;
    operation.current = null;
    setChangingTrack(null);
    joiningRef.current = false;
  }, [joiningRef]);
  useEffect(() => {
    if (operation.current && !samePlaybackTarget(status, operation.current.target)) cancel();
  }, [status, cancel]);
  useEffect(
    () => () => {
      operation.current = null;
    },
    [],
  );

  async function changeTrack(kind: NonNullable<typeof changingTrack>, streamIndex: number) {
    // The stream index belongs to the options rendered for this target, not a
    // later status sample that might have arrived before React committed it.
    const target = status;
    if (!samePlaybackTarget(statusRef.current, target)) return;
    if (joiningRef.current || !target.sessionId || !target.nowPlaying || (kind === "TV" && !canControl)) return;
    setTrackError(null);
    if (kind === "headphone" && !joined) {
      chooseCompanionStream(streamIndex);
      return;
    }
    const current = { target };
    operation.current = current;
    const active = () =>
      current === operation.current && joiningRef.current && samePlaybackTarget(statusRef.current, target);
    const loadHeadphones = async (index: number | null) => {
      // The TV may pause or seek during the media load. Use the latest session
      // sample, not the position or play state from the time of the selection.
      await startAudio(statusRef.current, offsetMs, index, true);
      if (!active() || !statusRef.current.companionAudio.available) return false;
      await synchronizePhonePlayback(statusRef.current, true);
      return active();
    };
    joiningRef.current = true;
    setChangingTrack(kind);
    try {
      if (kind === "TV") {
        if (!target.playbackTarget) throw new Error("Refresh playback before choosing a TV track.");
        await prepareTelevisionAudio(target.sessionId, { streamIndex, playbackTarget: target.playbackTarget });
        const confirmed = await waitForPlaybackState(
          target,
          next => next.televisionAudio.selectedIndex === streamIndex,
          fetchStatus,
          active,
        );
        if (!confirmed && active())
          setTrackError("The TV did not confirm that track. Check the TV audio or try again.");
      } else {
        const previous = companionStreamIndexRef.current;
        try {
          if (await loadHeadphones(streamIndex)) chooseCompanionStream(streamIndex);
        } catch {
          if (!active()) return;
          if (await loadHeadphones(previous))
            setTrackError("That audio track did not start. HearAlong restored the previous track.");
        }
      }
    } catch (reason) {
      if (!active()) return;
      if (kind === "TV")
        setTrackError(reason instanceof Error ? reason.message : "HearAlong could not change the TV audio track.");
      else {
        leave();
        setError("Companion audio stopped. Join again to use the previous track.");
      }
    } finally {
      if (operation.current === current) cancel();
    }
  }

  return {
    changingTrack,
    cancel,
    changeTelevisionStream: (index: number) => changeTrack("TV", index),
    changeCompanionStream: (index: number) => changeTrack("headphone", index),
  };
}
