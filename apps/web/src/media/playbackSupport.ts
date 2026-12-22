import type { MutableRefObject } from "react";
import type { SessionStatus } from "@hearalong/shared";
import type { ITimingStateVector } from "timing-object";

export interface AudioSessionLike extends EventTarget {
  type: string;
  readonly state?: "active" | "inactive" | "interrupted";
}

interface NavigatorWithAudioSession extends Navigator {
  audioSession?: AudioSessionLike;
}

export function audioSession(): AudioSessionLike | undefined {
  return (navigator as NavigatorWithAudioSession).audioSession;
}

export function setAudioSessionType(type: "ambient" | "auto" | "playback"): void {
  const session = audioSession();
  if (!session) return;
  try {
    session.type = type;
  } catch {
    // Audio Session is experimental. Standard HTML audio remains available.
  }
}

export async function repairAudioSession(signal?: AbortSignal): Promise<void> {
  const session = audioSession();
  if (!session) return;
  setAudioSessionType("ambient");
  await new Promise<void>(resolve => window.setTimeout(resolve, 0));
  if (!signal?.aborted) setAudioSessionType("playback");
}

export function requiresPlaybackGesture(reason: unknown): boolean {
  return reason instanceof DOMException && reason.name === "NotAllowedError";
}

export function ensurePageAudio(audioRef: MutableRefObject<HTMLAudioElement | null>): HTMLAudioElement {
  const audio = audioRef.current ?? new Audio();
  audioRef.current = audio;
  audio.setAttribute?.("playsinline", "");
  audio.setAttribute?.("aria-hidden", "true");
  if (audio instanceof HTMLElement && !audio.isConnected) {
    audio.className = "companion-audio-element";
    audio.tabIndex = -1;
    document.body.append(audio);
  }
  return audio;
}

const samples = new WeakMap<SessionStatus, number>();

export function observePosition(status: SessionStatus, requestedAt: number, receivedAt: number): void {
  const elapsed = Math.max(0, receivedAt - requestedAt);
  const reported = status.positionSampleAgeMs;
  // A coalesced provider read may predate our own HTTP request. Only the
  // transport portion, not time spent on an earlier access check, is round trip.
  const serverAge = typeof reported === "number" && Number.isFinite(reported) ? Math.max(0, reported) : 0;
  const handled = status.serverElapsedMs;
  const processing = typeof handled === "number" && Number.isFinite(handled) ? Math.max(0, handled) : serverAge;
  const networkAllowance = Math.min(250, Math.max(0, elapsed - processing) / 2);
  samples.set(status, receivedAt - serverAge - networkAllowance);
}

export function sampleAge(status: SessionStatus): number {
  const start = samples.get(status);
  return start === undefined ? 0 : Math.max(0, performance.now() - start);
}

export function positionNow(status: SessionStatus): number {
  if (!status.nowPlaying) return 0;
  const { durationMs, positionMs, paused } = status.nowPlaying;
  const estimate = Math.max(0, positionMs + (paused ? 0 : sampleAge(status)));
  return durationMs > 0 ? Math.min(durationMs, estimate) : estimate;
}

/** A positive headphone delay plays an earlier point in the track at the same TV time. */
export function headphonePositionSeconds(status: SessionStatus, delayMs: number): number {
  const duration = status.nowPlaying?.durationMs ?? 0;
  const position = Math.max(0, positionNow(status) - delayMs);
  return (duration > 0 ? Math.min(position, duration) : position) / 1_000;
}

/** The audio cannot start before the beginning of its track. Hold silence until it is due. */
export function headphonePrerollMs(status: SessionStatus, delayMs: number): number {
  return status.nowPlaying && !status.nowPlaying.paused ? Math.max(0, delayMs - positionNow(status)) : 0;
}

export function clearMediaSession(): void {
  setAudioSessionType("auto");
  if (!("mediaSession" in navigator)) return;
  navigator.mediaSession.metadata = null;
  navigator.mediaSession.playbackState = "none";
  try {
    navigator.mediaSession.setPositionState();
  } catch {
    /* optional browser API */
  }
}

export function waitForMetadata(audio: HTMLAudioElement, signal: AbortSignal, timeout = 300_000): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const finish = (error?: unknown) => {
      window.clearTimeout(timer);
      audio.removeEventListener("loadedmetadata", check);
      audio.removeEventListener("durationchange", check);
      audio.removeEventListener("error", fail);
      signal.removeEventListener("abort", cancel);
      if (error === undefined) resolve();
      else reject(error);
    };
    const check = () => {
      if (audio.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(audio.duration)) finish();
    };
    const fail = () => finish(new Error("The seekable companion audio could not load."));
    const cancel = () => finish(signal.reason);
    const timer = window.setTimeout(
      () => finish(new Error("The seekable companion audio did not become ready in time.")),
      timeout,
    );
    audio.addEventListener("loadedmetadata", check);
    audio.addEventListener("durationchange", check);
    audio.addEventListener("error", fail);
    signal.addEventListener("abort", cancel, { once: true });
    check();
  });
}

export function ignoreExpectedPlayAbort(promise: Promise<void>): Promise<void> {
  return promise.catch((reason: unknown) => {
    if (reason instanceof DOMException && reason.name === "AbortError") return;
    throw reason;
  });
}

export function gentleSyncUpdate({ position, velocity }: ITimingStateVector, currentTime: number) {
  if (velocity === 0) return { position, velocity };
  const drift = position - currentTime;
  return {
    position: currentTime,
    velocity: Math.abs(drift) < 0.05 ? velocity : drift > 0 ? 1.02 : 0.98,
  };
}
