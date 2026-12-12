import { useEffect, useRef, useState } from "react";
import type { SessionStatus } from "@hearalong/shared";

export function usePlaybackAnnouncements(
  joined: boolean,
  nowPlaying: SessionStatus["nowPlaying"],
  recoveryAnnouncement: string,
): string {
  const [announcement, setAnnouncement] = useState("");
  const announcedItemRef = useRef<string | null>(null);
  const announcedPauseRef = useRef<boolean | null>(null);

  useEffect(() => {
    if (recoveryAnnouncement) setAnnouncement(recoveryAnnouncement);
  }, [recoveryAnnouncement]);

  useEffect(() => {
    if (!joined || !nowPlaying) {
      if (!joined) setAnnouncement("");
      announcedItemRef.current = nowPlaying?.id ?? null;
      announcedPauseRef.current = nowPlaying?.paused ?? null;
      return;
    }
    if (announcedItemRef.current !== nowPlaying.id) {
      if (announcedItemRef.current !== null) {
        setAnnouncement(`Now playing ${nowPlaying.subtitle ?? nowPlaying.title}.`);
      }
      announcedItemRef.current = nowPlaying.id;
      announcedPauseRef.current = nowPlaying.paused;
      return;
    }
    if (announcedPauseRef.current !== null && announcedPauseRef.current !== nowPlaying.paused) {
      setAnnouncement(nowPlaying.paused ? "Playback paused." : "Playback resumed.");
    }
    announcedPauseRef.current = nowPlaying.paused;
  }, [joined, nowPlaying]);

  return announcement;
}
