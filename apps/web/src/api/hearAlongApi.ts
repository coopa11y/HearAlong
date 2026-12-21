import type { ControlRequest, SessionStatus } from "@hearalong/shared";
import { hearAlongFetch } from "./request.js";
import { observePosition } from "../media/playbackSupport.js";

interface ApiErrorBody {
  error?: string;
}

export class PlaybackAccessError extends Error {}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  const body = await response.json().catch(() => null) as ApiErrorBody | null;
  return body?.error ?? fallback;
}

export async function fetchSessionStatus(sessionId: string | null, signal?: AbortSignal): Promise<SessionStatus> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
  const requestedAt = performance.now();
  const timeout = AbortSignal.timeout(4_000);
  const response = await hearAlongFetch(`/api/session${query}`, { cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (response.status === 401 || response.status === 403) throw new PlaybackAccessError("Playback access ended. Sign in or ask an administrator for access.");
  if (!response.ok) throw new Error("HearAlong could not read the media server session.");
  const status = await response.json() as SessionStatus;
  observePosition(status, requestedAt, performance.now());
  return status;
}

export async function prepareTelevisionAudio(sessionId: string, streamIndex: number): Promise<void> {
  const response = await hearAlongFetch(`/api/session/${encodeURIComponent(sessionId)}/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ streamIndex }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(await errorMessage(response, "HearAlong could not switch the TV to the selected audio track."));
  }
}

export async function controlSession(sessionId: string, command: ControlRequest["command"]): Promise<void> {
  const response = await hearAlongFetch(`/api/session/${encodeURIComponent(sessionId)}/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command }),
  });
  if (!response.ok) throw new Error("HearAlong could not control primary playback.");
}
