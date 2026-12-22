import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ControlRequest, TelevisionTrackRequest } from "@hearalong/shared";
import { config } from "./config.js";
import { activePlaybackSessions, verifiedEmbyUser } from "./emby.js";
import { controlSession, prepareTelevisionAudio } from "./playback-control.js";
import { ensureBrowserAudio } from "./browser-audio.js";
import { streamAudio } from "./media.js";
import { currentStatus, playbackResponse, type StatusWithSource } from "./status.js";
import { embyConnection } from "./emby-connection.js";
import { playbackIdentity, sameReceiverEdition } from "./playback-edition.js";
import type { SetupAuth } from "./setup/auth.js";
import { playbackAdmission } from "./work-limit.js";
import { pinBrowserAudio } from "./browser-audio-cache.js";
import { openBrowserAudio, sendBrowserAudio } from "./browser-audio-transfer.js";
import { watchPlaybackTransfer } from "./playback-transfer.js";
import { decoderReady } from "./media-transport.js";
import { ProviderHealth } from "./provider-health.js";
import { browserAudioSegment } from "./browser-audio-segments.js";
import { PlaybackDenied, errorResponse } from "./playback-denied.js";
import { sendSegmentedPlayback, type PlaybackQuery } from "./segmented-playback.js";
import { playbackRead, routeAudience } from "./setup/route-audience.js";
import { companionInput } from "./companion-inputs.js";
import { verifyAudioRequest } from "./playback-generation.js";
import { verifyMediaGeneration } from "./media-generation.js";

const dependencies = {
  currentStatus,
  activePlaybackSessions,
  streamAudio,
  ensureBrowserAudio,
  controlSession,
  prepareTelevisionAudio,
  verifiedEmbyUser,
};
type PlaybackAuth = Pick<SetupAuth, "account">;

function authorization(auth: PlaybackAuth, request: FastifyRequest, reply: FastifyReply, admin = false) {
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

function requirePlaybackSource(query: PlaybackQuery, resolved: StatusWithSource): string {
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

export function registerPlaybackRoutes(
  app: FastifyInstance,
  auth: PlaybackAuth,
  deps: typeof dependencies & { browserAudioSegment?: typeof browserAudioSegment } = dependencies,
  providerHealth = new ProviderHealth(),
): void {
  const requests = playbackAdmission;
  async function confirmSession(guard: ReturnType<typeof authorization>, expected: string, target: string | undefined) {
    const sessions = await deps.activePlaybackSessions(guard.account);
    guard.assertValid();
    const current = sessions.find(session => playbackIdentity(session) === expected);
    if (
      !current ||
      !(await sameReceiverEdition(embyConnection(), current, target, guard.account.role === "listener"))
    ) {
      throw new PlaybackDenied(409, "The playing item or its access changed. Rejoin the current session.");
    }
    guard.assertValid();
    return current;
  }
  app.get("/api/health", routeAudience("public"), async (_request, reply) => {
    if (!(await decoderReady()))
      return reply.code(503).send({
        status: "error",
        reason: "decoder-unavailable",
        error: "The isolated media decoder is unavailable.",
      });
    return { status: config.setupComplete ? "ok" : "setup-required" };
  });
  app.get("/api/media-server/health", async (request, reply) => {
    if (auth.account(request)?.role !== "admin")
      return reply.code(403).send({ error: "Administrator access is required." });
    if (await providerHealth.available(deps.verifiedEmbyUser)) return { status: "ok" };
    return reply.code(503).send({ status: "error", error: "HearAlong could not authenticate with the media server." });
  });

  app.get<{ Querystring: PlaybackQuery }>("/api/session", playbackRead, async (request, reply) => {
    const requestedAt = performance.now();
    try {
      const guard = authorization(auth, request, reply);
      return await requests.run(guard.account.id, async () => {
        const result = await deps.currentStatus(request.query.sessionId, guard.account);
        guard.assertValid();
        const verified =
          guard.account.role === "listener" && result.playbackIdentity
            ? await confirmSession(guard, result.playbackIdentity, result.status.playbackTarget)
            : undefined;
        return playbackResponse(result, requestedAt, verified);
      });
    } catch (error) {
      return errorResponse(reply, error);
    }
  });

  function registerAudio(url: string, mode: "live" | "file" | "playlist" | "segment") {
    app.get<{ Querystring: PlaybackQuery }>(url, playbackRead, async (request, reply) => {
      const abort = new AbortController();
      const disconnect = () => abort.abort();
      reply.raw.once("close", disconnect);
      try {
        const guard = authorization(auth, request, reply);
        return await requests.run(guard.account.id, async () => {
          const { sessionId, startMs, streamIndex } = request.query;
          const index = streamIndex === undefined ? undefined : Number(streamIndex);
          if (index !== undefined && (!Number.isSafeInteger(index) || index < 0))
            throw new PlaybackDenied(400, "The companion audio track index is invalid.");
          const resolved = await deps.currentStatus(sessionId, guard.account);
          guard.assertValid();
          const identity = requirePlaybackSource(request.query, resolved);
          const input = companionInput(resolved.source, index);
          const etag = verifyAudioRequest(request, request.query.generation, input, mode === "file");
          const confirm = async () => {
            guard.assertValid();
            await confirmSession(guard, identity, resolved.status.playbackTarget);
            if (input?.generation) await verifyMediaGeneration(input.path, input.generation);
            guard.assertValid();
          };
          if (mode === "live") {
            const position = Number(startMs ?? resolved.status.nowPlaying?.positionMs ?? 0);
            if (!Number.isFinite(position) || position < 0)
              throw new PlaybackDenied(400, "The playback position is invalid.");
            await confirm();
            const close = watchPlaybackTransfer(reply, guard.account.id, guard.valid, confirm);
            try {
              deps.streamAudio(reply, resolved.source, position, index, guard.account.id);
            } catch (error) {
              close();
              throw error;
            }
            return reply;
          }
          if (mode === "playlist" || mode === "segment") {
            return await sendSegmentedPlayback({
              mode,
              request,
              reply,
              resolved,
              index,
              identity,
              accountId: guard.account.id,
              signal: abort.signal,
              convert: deps.browserAudioSegment ?? browserAudioSegment,
              confirm,
            });
          }
          const filename = await deps.ensureBrowserAudio(resolved.source, index, guard.account.id, abort.signal);
          await confirm();
          const unpin = pinBrowserAudio(filename);
          let close: () => void = unpin;
          let opened: Awaited<ReturnType<typeof openBrowserAudio>> | undefined;
          try {
            opened = await openBrowserAudio(filename).catch(() => {
              throw new PlaybackDenied(404, "The requested generated audio is unavailable.");
            });
            guard.assertValid();
            close = watchPlaybackTransfer(reply, guard.account.id, guard.valid, confirm, unpin);
            if (etag) reply.header("ETag", etag);
            return await sendBrowserAudio(opened, request, reply);
          } catch (error) {
            close();
            await opened?.handle.close();
            throw error;
          }
        });
      } catch (error) {
        return errorResponse(reply, error);
      } finally {
        reply.raw.removeListener("close", disconnect);
      }
    });
  }
  registerAudio("/api/audio", "live");
  registerAudio("/api/audio/file.m4a", "file");
  registerAudio("/api/audio/playlist.m3u8", "playlist");
  registerAudio("/api/audio/segment.ts", "segment");

  registerTelevisionControls(app, auth, deps);
}

function registerTelevisionControls(app: FastifyInstance, auth: PlaybackAuth, deps: typeof dependencies) {
  app.post<{ Params: { sessionId: string }; Body: ControlRequest }>(
    "/api/session/:sessionId/control",
    async (request, reply) => {
      try {
        const guard = authorization(auth, request, reply, true);
        if (request.body?.command !== "pause" && request.body?.command !== "unpause")
          throw new PlaybackDenied(400, "Unsupported control command.");
        await playbackAdmission.run(guard.account.id, () =>
          deps.controlSession(request.params.sessionId, request.body, guard.valid),
        );
        return reply.code(204).send();
      } catch (error) {
        return errorResponse(reply, error);
      }
    },
  );
  app.post<{ Params: { sessionId: string }; Body: TelevisionTrackRequest }>(
    "/api/session/:sessionId/prepare",
    async (request, reply) => {
      try {
        const guard = authorization(auth, request, reply, true);
        const index = request.body?.streamIndex;
        if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0)
          throw new PlaybackDenied(400, "Select a primary playback audio track explicitly.");
        const target = request.body.playbackTarget;
        if (typeof target !== "string" || !/^[0-9a-f]{64}$/.test(target))
          throw new PlaybackDenied(400, "Reload HearAlong, then choose the TV track again.");
        const result = await playbackAdmission.run(guard.account.id, () =>
          deps.prepareTelevisionAudio(request.params.sessionId, index, target, guard.valid),
        );
        guard.assertValid();
        return result;
      } catch (error) {
        return errorResponse(reply, error);
      }
    },
  );
}
