import type { FastifyReply } from "fastify";
import { MediaBusyError } from "./work-limit.js";

export class PlaybackDenied extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function errorResponse(reply: FastifyReply, error: unknown) {
  if (reply.raw.destroyed) return reply;
  if (error instanceof PlaybackDenied) return reply.code(error.status).send({ error: error.message });
  if (error instanceof MediaBusyError) return reply.code(503).header("Retry-After", "2").send({ error: error.message });
  reply.log.warn({ kind: error instanceof Error ? error.name : "UnknownError" }, "Playback request failed");
  return reply.code(502).send({ error: "HearAlong could not complete the playback request." });
}
