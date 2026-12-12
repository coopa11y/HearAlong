import { useRef } from "react";
import type { ITimingObject } from "timing-object";

export function useCompanionAudioResources(offsetMs: number) {
  return {
    audioRef: useRef<HTMLAudioElement | null>(null),
    timingObjectRef: useRef<ITimingObject | null>(null),
    deleteTimingsrcRef: useRef<(() => void) | null>(null),
    audioGenerationRef: useRef(0),
    preparationRef: useRef<AbortController | null>(null),
    disposeSourceRef: useRef<(() => void) | null>(null),
    failedSegmentRef: useRef(false),
    recoverSourceRef: useRef<((reason: string) => Promise<void>) | null>(null),
    joinedItemIdRef: useRef<string | null>(null),
    lastPausedRef: useRef<boolean | null>(null),
    lastOffsetRef: useRef(offsetMs),
    interruptedRef: useRef(false),
    recoveryTimerRef: useRef<number | null>(null),
    joiningRef: useRef(false),
  };
}
