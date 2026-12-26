import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";
import { PlaybackDenied } from "./playback-denied.js";
import { timingUnavailable } from "./playback-timing.js";
import type { PlaybackQuery } from "./segmented-playback.js";
import type { SetupAuth } from "./setup/auth.js";
import type { StatusWithSource } from "./status.js";

export type PlaybackAuth = Pick<SetupAuth, "account">;

export function authorizePlayback(auth: PlaybackAuth, request: FastifyRequest, reply: FastifyReply, admin = false) {
  const account = auth.account(request);
  if (!account || (admin && account.role !== "admin"))
    throw new PlaybackDenied(account ? 403 : 401, "Playback access is not authorized.");
  const revision = config.runtimeRevision;
  const valid = () => {
    const current = auth.account(request);
    return (
      config.runtimeRevision === revision &&
      !request.raw.aborted &&
      !reply.raw.destroyed &&
      current?.id === account.id &&
      current.role === account.role &&
      current.grantSource === account.grantSource &&
      current.embyUserId === account.embyUserId &&
      current.embyDeviceId === account.embyDeviceId
    );
  };
  const assertValid = () => {
    if (!valid()) throw new PlaybackDenied(403, "Playback authorization changed. Rejoin the session.");
  };
  return { account, valid, assertValid };
}

export function requirePlaybackSource(query: PlaybackQuery, resolved: StatusWithSource): string {
  if (resolved.waitingForTiming) throw timingUnavailable();
  const { sessionId, itemId, playbackTarget } = query;
  if (
    (sessionId && sessionId !== resolved.status.sessionId) ||
    (itemId && itemId !== resolved.status.nowPlaying?.id) ||
    (playbackTarget !== undefined && playbackTarget !== resolved.status.playbackTarget)
  ) {
    throw new PlaybackDenied(409, "The playing item changed. Rejoin the current session.");
  }
  if (!resolved.playbackIdentity) throw new PlaybackDenied(409, "No authorized playback session is active.");
  if (!resolved.source.available) throw new PlaybackDenied(404, "Companion audio is unavailable.");
  return resolved.playbackIdentity;
}
