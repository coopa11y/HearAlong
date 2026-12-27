import { useEffect, useRef, useState, type RefObject } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { sampleAge } from "../media/playbackSupport.js";
import { samePlaybackTarget } from "./playbackCommand.js";

const MAX_SAMPLE_AGE_MS = 4_000;

export function useStatusContinuity({
  joined,
  status,
  reconnecting,
  joining,
  hold,
  repair,
  leave,
}: {
  joined: boolean;
  status: SessionStatus;
  reconnecting: boolean;
  joining: RefObject<boolean>;
  hold: () => void;
  repair: (reason: string) => Promise<void>;
  leave: () => void;
}) {
  const [expired, setExpired] = useState(false);
  const interrupted = useRef<SessionStatus | null>(null);

  useEffect(() => {
    if (!joined) {
      interrupted.current = null;
      setExpired(false);
      return;
    }
    if (!status.sessionId || !status.nowPlaying) return;
    if (!reconnecting && sampleAge(status) < MAX_SAMPLE_AGE_MS) {
      setExpired(false);
      const previous = interrupted.current;
      interrupted.current = null;
      if (previous && previous.sessionId !== status.sessionId) {
        leave();
        return;
      }
      if (samePlaybackTarget(previous, status)) void repair("reconnecting to the TV");
    }
    const expire = () => {
      if (interrupted.current) return;
      interrupted.current = status;
      if (joining.current) {
        leave();
        return;
      }
      hold();
      setExpired(true);
    };
    const timer = window.setTimeout(expire, Math.max(0, MAX_SAMPLE_AGE_MS - sampleAge(status)));
    return () => window.clearTimeout(timer);
  }, [joined, joining, status, reconnecting, hold, repair, leave]);

  return reconnecting || expired;
}
