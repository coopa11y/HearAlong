import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ControlRequest } from "@hearalong/shared";
import { config } from "./config.js";
import { activePlaybackSessions, verifiedEmbyUser } from "./emby.js";
import { controlSession, prepareTelevisionAudio } from "./playback-control.js";
import { ensureBrowserAudio } from "./browser-audio.js";
import { streamAudio } from "./media.js";
import { currentStatus, playbackIdentity } from "./status.js";
import type { SetupAuth } from "./setup/auth.js";
import { MediaBusyError, playbackAdmission } from "./work-limit.js";
import { pinBrowserAudio } from "./browser-audio-cache.js";
import { openBrowserAudio, sendBrowserAudio } from "./browser-audio-transfer.js";
import { watchPlaybackTransfer } from "./playback-transfer.js";
import { decoderReady } from "./media-transport.js";
import { ProviderHealth } from "./provider-health.js";
import { browserAudioSegment } from "./browser-audio-segments.js";
import { PlaybackDenied } from "./playback-denied.js";
import { sendSegmentedPlayback, type PlaybackQuery } from "./segmented-playback.js";
import { playbackRead, routeAudience } from "./setup/route-audience.js";

const dependencies = { currentStatus, activePlaybackSessions, streamAudio, ensureBrowserAudio, controlSession, prepareTelevisionAudio, verifiedEmbyUser };
type PlaybackAuth = Pick<SetupAuth, "account">;

function authorization(auth: PlaybackAuth, request: FastifyRequest, reply: FastifyReply, admin = false) {
  const account = auth.account(request);
  if (!account || admin && account.role !== "admin") throw new PlaybackDenied(account ? 403 : 401, "Playback access is not authorized.");
  const revision = config.runtimeRevision;
  const valid = () => {
    const current = auth.account(request);
    return config.runtimeRevision === revision && !request.raw.aborted && !reply.raw.destroyed
      && current?.id === account.id && current.role === account.role && current.grantSource === account.grantSource
      && current.embyUserId === account.embyUserId && current.embyDeviceId === account.embyDeviceId;
  };
  const assertValid = () => { if (!valid()) throw new PlaybackDenied(403, "Playback authorization changed. Rejoin the session."); };
  return { account, valid, assertValid };
}

function errorResponse(reply: FastifyReply, error: unknown) {
  if (reply.raw.destroyed) return reply;
  if (error instanceof PlaybackDenied) return reply.code(error.status).send({ error: error.message });
  if (error instanceof MediaBusyError) return reply.code(503).header("Retry-After", "2").send({ error: error.message });
  reply.log.warn({ kind: error instanceof Error ? error.name : "UnknownError" }, "Playback request failed");
  return reply.code(502).send({ error: "HearAlong could not complete the playback request." });
}

export function registerPlaybackRoutes(app: FastifyInstance, auth: PlaybackAuth,
  deps: typeof dependencies & { browserAudioSegment?: typeof browserAudioSegment } = dependencies, providerHealth = new ProviderHealth()): void {
  const requests = playbackAdmission;
  async function confirmSession(guard: ReturnType<typeof authorization>, expected: string) {
    const sessions = await deps.activePlaybackSessions(guard.account);
    guard.assertValid();
    if (!sessions.some((session) => playbackIdentity(session) === expected)) {
      throw new PlaybackDenied(409, "The playing item or its access changed. Rejoin the current session.");
    }
  }
  app.get("/api/health", routeAudience("public"), async (_request, reply) => {
    if (!await decoderReady()) return reply.code(503).send({
      status: "error", reason: "decoder-unavailable", error: "The isolated media decoder is unavailable.",
    });
    return { status: config.setupComplete ? "ok" : "setup-required" };
  });
  app.get("/api/media-server/health", async (request, reply) => {
    if (auth.account(request)?.role !== "admin") return reply.code(403).send({ error: "Administrator access is required." });
    if (await providerHealth.available(deps.verifiedEmbyUser)) return { status: "ok" };
    return reply.code(503).send({ status: "error", error: "HearAlong could not authenticate with the media server." });
  });

  app.get<{ Querystring: PlaybackQuery }>("/api/session", playbackRead, async (request, reply) => {
    try {
      const guard = authorization(auth, request, reply);
      return await requests.run(guard.account.id, async () => {
        const result = await deps.currentStatus(request.query.sessionId, guard.account);
        guard.assertValid();
        if (guard.account.role === "listener" && result.playbackIdentity) await confirmSession(guard, result.playbackIdentity);
        return result.status;
      });
    } catch (error) { return errorResponse(reply, error); }
  });

  function registerAudio(url: string, mode: "live" | "file" | "playlist" | "segment") {
    app.get<{ Querystring: PlaybackQuery }>(url, playbackRead, async (request, reply) => {
      const abort = new AbortController();
      const disconnect = () => abort.abort();
      reply.raw.once("close", disconnect);
      try {
        const guard = authorization(auth, request, reply);
        return await requests.run(guard.account.id, async () => {
          const { sessionId, itemId, startMs, streamIndex } = request.query;
          const index = streamIndex === undefined ? undefined : Number(streamIndex);
          if (index !== undefined && (!Number.isSafeInteger(index) || index < 0)) throw new PlaybackDenied(400, "The companion audio track index is invalid.");
          const resolved = await deps.currentStatus(sessionId, guard.account);
          guard.assertValid();
          if ((sessionId && sessionId !== resolved.status.sessionId) || (itemId && itemId !== resolved.status.nowPlaying?.id)) {
            throw new PlaybackDenied(409, "The playing item changed. Rejoin the current session.");
          }
          if (!resolved.playbackIdentity) throw new PlaybackDenied(409, "No authorized playback session is active.");
          const identity = resolved.playbackIdentity;
          if (!resolved.source.available) throw new PlaybackDenied(404, "Companion audio is unavailable.");
          if (mode === "live") {
            const position = Number(startMs ?? resolved.status.nowPlaying?.positionMs ?? 0);
            if (!Number.isFinite(position) || position < 0) throw new PlaybackDenied(400, "The playback position is invalid.");
            await confirmSession(guard, identity);
            const close = watchPlaybackTransfer(reply, guard.account.id, guard.valid, () => confirmSession(guard, identity));
            try { deps.streamAudio(reply, resolved.source, position, index, guard.account.id); }
            catch (error) { close(); throw error; }
            return reply;
          }
          if (mode === "playlist" || mode === "segment") {
            return await sendSegmentedPlayback({ mode, request, reply, resolved, index, identity, accountId: guard.account.id,
              signal: abort.signal, convert: deps.browserAudioSegment ?? browserAudioSegment,
              confirm: () => { guard.assertValid(); return confirmSession(guard, identity); } });
          }
          const filename = await deps.ensureBrowserAudio(resolved.source, index, guard.account.id, abort.signal);
          guard.assertValid();
          await confirmSession(guard, identity);
          const unpin = pinBrowserAudio(filename);
          let close: () => void = unpin;
          let opened: Awaited<ReturnType<typeof openBrowserAudio>> | undefined;
          try {
            opened = await openBrowserAudio(filename).catch(() => { throw new PlaybackDenied(404, "The requested generated audio is unavailable."); });
            guard.assertValid();
            close = watchPlaybackTransfer(reply, guard.account.id, guard.valid, () => confirmSession(guard, identity), unpin);
            return await sendBrowserAudio(opened, request, reply);
          } catch (error) { close(); await opened?.handle.close(); throw error; }
        });
      } catch (error) { return errorResponse(reply, error); }
      finally { reply.raw.removeListener("close", disconnect); }
    });
  }
  registerAudio("/api/audio", "live");
  registerAudio("/api/audio/file.m4a", "file");
  registerAudio("/api/audio/playlist.m3u8", "playlist");
  registerAudio("/api/audio/segment.ts", "segment");

  app.post<{ Params: { sessionId: string }; Body: ControlRequest }>("/api/session/:sessionId/control", async (request, reply) => {
    try {
      const guard = authorization(auth, request, reply, true);
      if (request.body?.command !== "pause" && request.body?.command !== "unpause") throw new PlaybackDenied(400, "Unsupported control command.");
      await requests.run(guard.account.id, () => deps.controlSession(request.params.sessionId, request.body, guard.valid));
      return reply.code(204).send();
    } catch (error) { return errorResponse(reply, error); }
  });
  app.post<{ Params: { sessionId: string }; Body: { streamIndex?: number } }>("/api/session/:sessionId/prepare", async (request, reply) => {
    try {
      const guard = authorization(auth, request, reply, true);
      const index = request.body?.streamIndex;
      if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) throw new PlaybackDenied(400, "Select a primary playback audio track explicitly.");
      const result = await requests.run(guard.account.id, () => deps.prepareTelevisionAudio(request.params.sessionId, index, guard.valid));
      guard.assertValid();
      return result;
    } catch (error) { return errorResponse(reply, error); }
  });
}
