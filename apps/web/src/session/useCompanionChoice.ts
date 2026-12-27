import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { playbackKey } from "./playbackCommand.js";
import { preferredCompanionIndex, type CompanionPreference } from "./preferredCompanion.js";

export function useCompanionChoice(statusRef: RefObject<SessionStatus>, preferences?: CompanionPreference) {
  const [selectedCompanionStreamIndex, setSelectedCompanionStreamIndex] = useState<number | null>(null);
  const statusItemIdRef = useRef<string | null>(null);
  const companionStreamIndexRef = useRef<number | null>(null);
  const manualCompanionChoice = useRef(false);
  const preferencesRef = useRef(preferences);
  useLayoutEffect(() => {
    preferencesRef.current = preferences;
  }, [preferences]);

  const followItem = useCallback((next: SessionStatus) => {
    const itemKey = next.nowPlaying ? playbackKey(next) : null;
    if (
      itemKey &&
      (itemKey !== statusItemIdRef.current ||
        !next.companionAudio.streams.some(stream => stream.index === companionStreamIndexRef.current))
    ) {
      statusItemIdRef.current = itemKey;
      manualCompanionChoice.current = false;
      const index = preferredCompanionIndex(next.companionAudio, preferencesRef.current);
      companionStreamIndexRef.current = index;
      setSelectedCompanionStreamIndex(index);
    }
  }, []);

  const chooseCompanionStream = useCallback((streamIndex: number | null) => {
    manualCompanionChoice.current = true;
    companionStreamIndexRef.current = streamIndex;
    setSelectedCompanionStreamIndex(streamIndex);
  }, []);

  const companionForJoin = useCallback(() => {
    if (manualCompanionChoice.current) return companionStreamIndexRef.current;
    const index = preferredCompanionIndex(statusRef.current.companionAudio, preferencesRef.current);
    companionStreamIndexRef.current = index;
    setSelectedCompanionStreamIndex(index);
    return index;
  }, [statusRef]);

  return { followItem, chooseCompanionStream, companionForJoin, selectedCompanionStreamIndex, companionStreamIndexRef };
}
