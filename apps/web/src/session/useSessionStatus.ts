import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { SessionStatus } from "@hearalong/shared";
import { fetchSessionStatus, PlaybackAccessError } from "../api/hearAlongApi.js";
import { readDeviceValue, saveDeviceValue } from "../api/deviceStorage.js";
import { mediaServerStorageKey } from "../api/mediaServerUrl.js";
import { playbackKey } from "./playbackCommand.js";
import { preferredCompanionIndex, type CompanionPreference } from "./preferredCompanion.js";

const EMPTY_STATUS: SessionStatus = {
  state: "idle",
  sessionId: null,
  deviceName: null,
  availableSessions: [],
  nowPlaying: null,
  televisionAudio: { selectedIndex: null, streams: [] },
  companionAudio: { available: false, reason: "Looking for primary playback…", streamIndex: null, streamTitle: null, streams: [] },
  checkedAt: new Date(0).toISOString(),
};
const MISSING_SESSION_GRACE_MS = 5_000;

function forSelectedDevice(status: SessionStatus, selected: string | null, explicit: boolean) {
  if (!explicit || !selected || status.sessionId === selected || (status.state === "unavailable" && !status.nowPlaying)) return status;
  return { ...EMPTY_STATUS, availableSessions: status.availableSessions,
    companionAudio: { ...EMPTY_STATUS.companionAudio, reason: "That playback device is unavailable. Choose another device or wait for playback." } };
}

export function useSessionStatus(accountId?: string, preferences?: CompanionPreference) {
  const sessionKey = mediaServerStorageKey(accountId && accountId !== "owner" ? `hearalong:session:v1:${accountId}` : "hearalong-session-id");
  const [status, setStatus] = useState<SessionStatus>(EMPTY_STATUS);
  const [loading, setLoading] = useState(true);
  const [reconnecting, setReconnecting] = useState(false);
  const [accessLost, setAccessLost] = useState(false);
  const [choosingDevice, setChoosingDevice] = useState(false);
  const explicitDevice = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedSessionId, setSelectedSessionId] = useState(() => readDeviceValue(sessionKey));
  const [selectedCompanionStreamIndex, setSelectedCompanionStreamIndex] = useState<number | null>(null);
  const statusItemIdRef = useRef<string | null>(null);
  const companionStreamIndexRef = useRef<number | null>(null);
  const manualCompanionChoice = useRef(false);
  const preferencesRef = useRef(preferences);
  useLayoutEffect(() => { preferencesRef.current = preferences; }, [preferences]);
  const missingSessionSinceRef = useRef<number | null>(null);
  const statusRef = useRef(status);
  const selectionRef = useRef(selectedSessionId);
  const selectionGeneration = useRef(0);
  const requestSequence = useRef(0);
  const lastApplied = useRef(0);
  const background = useRef<AbortController | null>(null);

  const setSession = useCallback((id: string) => {
    if (selectionRef.current !== id) {
      selectionRef.current = id;
      selectionGeneration.current += 1;
      background.current?.abort();
      setSelectedSessionId(id);
      saveDeviceValue(sessionKey, id);
    }
  }, [sessionKey]);

  const fetchStatus = useCallback(async (signal?: AbortSignal) => {
    const generation = selectionGeneration.current;
    const sequence = ++requestSequence.current;
    const selectedSessionId = selectionRef.current;
    const isCurrent = () => !signal?.aborted && generation === selectionGeneration.current && sequence >= lastApplied.current;
    try {
      const snapshot = await fetchSessionStatus(selectedSessionId, signal);
      if (!isCurrent()) return null;
      lastApplied.current = sequence;
      const next = forSelectedDevice(snapshot, selectedSessionId, explicitDevice.current);
      setAccessLost(next.state === "unavailable" && !next.nowPlaying);
      const preferredStillAvailable = selectedSessionId
        ? next.availableSessions.some((candidate) => candidate.id === selectedSessionId)
        : false;
      if (!explicitDevice.current && selectedSessionId && !next.sessionId && next.availableSessions.length > 0 && !preferredStillAvailable) {
        missingSessionSinceRef.current ??= Date.now();
        if (Date.now() - missingSessionSinceRef.current >= MISSING_SESSION_GRACE_MS) {
          const replacement = next.availableSessions[0]!.id;
          missingSessionSinceRef.current = null;
          setSession(replacement);
        }
      } else {
        missingSessionSinceRef.current = null;
      }
      if (next.sessionId && next.sessionId !== selectedSessionId) {
        setSession(next.sessionId);
      }
      const itemKey = next.nowPlaying ? playbackKey(next) : null;
      if (itemKey && (itemKey !== statusItemIdRef.current || !next.companionAudio.streams.some(stream => stream.index === companionStreamIndexRef.current))) {
        statusItemIdRef.current = itemKey;
        manualCompanionChoice.current = false;
        const index = preferredCompanionIndex(next.companionAudio, preferencesRef.current);
        companionStreamIndexRef.current = index;
        setSelectedCompanionStreamIndex(index);
      }
      statusRef.current = next;
      setStatus(next);
      setReconnecting(false);
      setError(null);
      return next;
    } catch (reason) {
      if (isCurrent()) {
        lastApplied.current = sequence;
        const denied = reason instanceof PlaybackAccessError;
        if (denied) {
          statusRef.current = EMPTY_STATUS;
          setStatus(EMPTY_STATUS);
          setAccessLost(true);
        }
        setReconnecting(!denied);
        setError(reason instanceof Error ? reason.message : "HearAlong is unavailable.");
      }
      return null;
    } finally {
      if (isCurrent()) {
        setLoading(false);
        setChoosingDevice(false);
      }
    }
  }, [setSession]);

  const startPolling = useCallback(() => {
    const controller = new AbortController();
    background.current = controller;
    let timer: number | undefined;
    let failures = 0;
    async function poll() {
      const status = await fetchStatus(controller.signal);
      if (controller.signal.aborted) return;
      failures = status ? 0 : Math.min(3, failures + 1);
      timer = window.setTimeout(() => void poll(), 1_000 * 2 ** failures);
    }
    void poll();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [fetchStatus]);

  const chooseSession = useCallback((sessionId: string) => {
    if (selectionRef.current !== sessionId) {
      explicitDevice.current = true;
      setChoosingDevice(true);
      setError(null);
      setReconnecting(false);
      const pending = { ...EMPTY_STATUS, availableSessions: statusRef.current.availableSessions };
      statusRef.current = pending;
      setStatus(pending);
    }
    setSession(sessionId);
  }, [setSession]);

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
  }, []);

  return {
    status,
    statusRef,
    loading,
    reconnecting,
    connectionError: error,
    fetchStatus,
    startPolling,
    selectedSessionId,
    choosingDevice,
    accessLost,
    selectedTelevisionStreamIndex: status.televisionAudio.selectedIndex,
    selectedCompanionStreamIndex,
    companionStreamIndexRef,
    chooseSession,
    chooseCompanionStream,
    companionForJoin,
  };
}

export function useSessionPolling(session: ReturnType<typeof useSessionStatus>, enabled: boolean): void {
  const { startPolling, selectedSessionId } = session;
  useEffect(() => {
    if (enabled) return startPolling();
  }, [enabled, startPolling, selectedSessionId]);
}
