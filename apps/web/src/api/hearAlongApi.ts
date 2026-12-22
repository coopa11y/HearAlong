import type { ControlRequest, SessionStatus, TelevisionTrackRequest } from "@hearalong/shared";
import { hearAlongFetch } from "./request.js";
import { matchesResponse } from "./responseContract.js";
import { observePosition } from "../media/playbackSupport.js";

interface ApiErrorBody {
  error?: string;
}

export class PlaybackAccessError extends Error {}
export class TelevisionCommandError extends Error {}

async function errorMessage(response: Response, fallback: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as ApiErrorBody | null;
  return body?.error ?? fallback;
}

export async function fetchSessionStatus(sessionId: string | null, signal?: AbortSignal): Promise<SessionStatus> {
  const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
  const requestedAt = performance.now();
  const timeout = AbortSignal.timeout(4_000);
  const response = await hearAlongFetch(`/api/session${query}`, {
    cache: "no-store",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (response.status === 401 || response.status === 403)
    throw new PlaybackAccessError("Playback access ended. Sign in or ask an administrator for access.");
  if (!response.ok) throw new Error("HearAlong could not read the media server session.");
  const status = (await response.json()) as SessionStatus;
  if (!matchesResponse("/api/session", status))
    throw new Error("Invalid playback status. Refresh HearAlong and check the current player.");
  observePosition(status, requestedAt, performance.now());
  return status;
}

export async function prepareTelevisionAudio(sessionId: string, selection: TelevisionTrackRequest): Promise<void> {
  const response = await hearAlongFetch(`/api/session/${encodeURIComponent(sessionId)}/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(selection),
    signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) {
    throw new Error(await errorMessage(response, "HearAlong could not switch the TV to the selected audio track."));
  }
}

export async function controlSession(sessionId: string, control: ControlRequest): Promise<void> {
  const response = await hearAlongFetch(`/api/session/${encodeURIComponent(sessionId)}/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(control),
    signal: AbortSignal.timeout(8_000),
  });
  if (response.ok) return;
  if (response.status === 401 || response.status === 403) {
    throw new TelevisionCommandError(
      "TV control access ended. Sign in again or ask an administrator to check playback access.",
    );
  }
  const action = control.command === "pause" ? "pause" : "resume";
  if (response.status === 400 || response.status === 409)
    throw new TelevisionCommandError(
      `Playback changed. Refresh HearAlong and check the current title before trying to ${action} again.`,
    );
  if (response.status === 404) {
    throw new TelevisionCommandError(
      `The player did not accept the ${action} request. Check the selected playback device and use its remote.`,
    );
  }
  throw new TelevisionCommandError(
    `The server could not confirm the ${action} request. Check the TV before using its remote.`,
  );
}
