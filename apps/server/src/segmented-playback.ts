import { createHash } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { segmentMs } from "./audio-segment-format.js";
import { browserAudioSegment, segmentPlaylist, sendAudioSegment, timelineDuration } from "./browser-audio-segments.js";
import { companionInput } from "./companion-inputs.js";
import { mediaServerKey } from "./media-server-scope.js";
import { PlaybackDenied } from "./playback-denied.js";
import type { StatusWithSource } from "./status.js";

export type PlaybackQuery = {
  itemId?: string;
  sessionId?: string;
  playbackTarget?: string;
  streamIndex?: string;
  startMs?: string;
  segment?: string;
  playing?: string;
  generation?: string;
};

type SegmentRequest = {
  mode: "playlist" | "segment";
  request: FastifyRequest<{ Querystring: PlaybackQuery }>;
  reply: FastifyReply;
  resolved: StatusWithSource;
  index: number | undefined;
  identity: string;
  accountId: string;
  signal: AbortSignal;
  confirm: () => Promise<void>;
  convert: typeof browserAudioSegment;
};

export async function sendSegmentedPlayback({
  mode,
  request,
  reply,
  resolved,
  identity,
  index,
  accountId,
  signal,
  confirm,
  convert,
}: SegmentRequest) {
  const { sessionId, itemId, startMs, segment } = request.query;
  if (typeof sessionId !== "string" || !sessionId || typeof itemId !== "string" || !itemId) {
    throw new PlaybackDenied(400, "A playback session and item are required.");
  }
  const duration = timelineDuration(resolved.status.nowPlaying?.durationMs);
  const track = index ?? resolved.source.streamIndex;
  const input = companionInput(resolved.source, index);
  if (!duration || !input || track === null) throw new PlaybackDenied(404, "A seekable audio timeline is unavailable.");
  // A provider can switch renditions while keeping its item and session IDs.
  const playing = createHash("sha256")
    .update(
      JSON.stringify([
        identity,
        resolved.status.playbackTarget,
        duration,
        input.path,
        input.streamIndex,
        input.generation,
      ]),
    )
    .digest("hex");
  if (mode === "playlist") {
    const start = startMs === undefined ? undefined : Number(startMs);
    if (start !== undefined && (!Number.isSafeInteger(start) || start < 0)) {
      throw new PlaybackDenied(400, "The playback position is invalid.");
    }
    await confirm();
    const params = new URLSearchParams({ sessionId, itemId, streamIndex: String(track), playing });
    const server = mediaServerKey();
    if (server) params.set("server", server);
    return reply
      .type("application/vnd.apple.mpegurl")
      .header("Cache-Control", "private, no-store")
      .send(segmentPlaylist(duration, start, piece => `/api/audio/segment.ts?${params}&segment=${piece}`));
  }
  if (typeof segment !== "string" || !/^\d{1,4}$/.test(segment))
    throw new PlaybackDenied(400, "The audio segment index is invalid.");
  if (index === undefined || request.query.playing !== playing) {
    throw new PlaybackDenied(409, "The companion audio timeline changed. Rejoin the current session.");
  }
  const start = Number(segment) * segmentMs;
  if (start >= duration) throw new PlaybackDenied(416, "The audio segment is outside the playback timeline.");
  const chunk = await convert(
    {
      type: "segment",
      input: input.path,
      stream: input.streamIndex,
      start,
      duration: Math.min(segmentMs, duration - start),
    },
    accountId,
    signal,
  );
  await confirm();
  return sendAudioSegment(chunk, request, reply);
}
