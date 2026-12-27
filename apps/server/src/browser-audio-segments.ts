import { mediaGeneration, verifyMediaGeneration } from "./media-generation.js";
import type { FastifyReply, FastifyRequest } from "fastify";
import { LRUCache } from "lru-cache";
import {
  maxSegmentBytes,
  maxTimelineMs,
  segmentArguments,
  segmentMs,
  validSegmentTiming,
  type SegmentJob,
} from "./audio-segment-format.js";
import { audioRange } from "./browser-audio-transfer.js";
import { config } from "./config.js";
import { mediaProcess } from "./media-transport.js";
import { WorkLimit } from "./work-limit.js";

const cacheBudget = 24 * 1024 ** 2;
const cacheEntries = 128;
const conversions = new WorkLimit(4, 2);
const cache = new LRUCache<string, Buffer>({
  max: cacheEntries,
  maxSize: cacheBudget,
  sizeCalculation: audio => audio.length,
});
const inflight = new Map<string, { result: Promise<Buffer>; controller: AbortController; listeners: number }>();

export function timelineDuration(duration: number | undefined): number | undefined {
  return typeof duration === "number" && Number.isSafeInteger(duration) && duration > 0 && duration <= maxTimelineMs
    ? duration
    : undefined;
}

export function segmentPlaylist(duration: number, start: number | undefined, url: (index: number) => string): string {
  const lines = [
    "#EXTM3U",
    "#EXT-X-VERSION:6",
    "#EXT-X-TARGETDURATION:10",
    "#EXT-X-MEDIA-SEQUENCE:0",
    "#EXT-X-PLAYLIST-TYPE:VOD",
  ];
  if (start !== undefined) {
    lines.push(
      `#EXT-X-START:TIME-OFFSET=${(Math.min(start, Math.max(0, duration - 100)) / 1000).toFixed(3)},PRECISE=YES`,
    );
  }
  for (let time = 0; time < duration; time += segmentMs) {
    lines.push(`#EXTINF:${(Math.min(segmentMs, duration - time) / 1000).toFixed(3)},`, url(time / segmentMs));
  }
  return [...lines, "#EXT-X-ENDLIST", ""].join("\n");
}

async function convert(job: SegmentJob, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const output = mediaProcess(job, config.ffmpegPath, segmentArguments(job), 20_000, signal);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of output) {
    length += chunk.length;
    if (length > maxSegmentBytes) throw new Error("Audio segment exceeded its size limit.");
    chunks.push(chunk);
  }
  const audio = Buffer.concat(chunks, length);
  if (length < 188 * 3 || length % 188 !== 0 || audio[0] !== 0x47 || audio[188] !== 0x47) {
    throw new Error("Audio segment was empty or invalid.");
  }
  return audio;
}

export async function browserAudioSegment(job: SegmentJob, owner: string, signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  if (!validSegmentTiming(job.start, job.duration)) throw new Error("Invalid audio segment bounds.");
  const generation = await mediaGeneration(job.input);
  signal.throwIfAborted();
  const key = JSON.stringify([generation, job.stream, job.start, job.duration]);
  const cached = cache.get(key);
  if (cached) return cached;
  let active = inflight.get(key);
  if (!active || active.controller.signal.aborted) {
    const controller = new AbortController();
    const result = conversions
      .run(owner, () => convert(job, controller.signal))
      .then(async audio => {
        await verifyMediaGeneration(job.input, generation);
        controller.signal.throwIfAborted();
        cache.set(key, audio);
        return audio;
      })
      .finally(() => {
        if (inflight.get(key)?.controller === controller) inflight.delete(key);
      });
    active = { result, controller, listeners: 0 };
    inflight.set(key, active);
  }
  active.listeners++;
  let cancel!: () => void;
  try {
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
    });
    return await Promise.race([active.result, aborted]);
  } finally {
    signal.removeEventListener("abort", cancel);
    if (--active.listeners === 0 && signal.aborted) active.controller.abort();
  }
}

export function sendAudioSegment(audio: Buffer, request: FastifyRequest, reply: FastifyReply) {
  const range = audioRange(request.headers.range, audio.length);
  reply.type("video/mp2t").header("Cache-Control", "private, no-store").header("Accept-Ranges", "bytes");
  if (!range) return reply.code(416).header("Content-Range", `bytes */${audio.length}`).send();
  const { start, end } = range;
  if (request.headers.range) reply.code(206).header("Content-Range", `bytes ${start}-${end}/${audio.length}`);
  reply.header("Content-Length", end - start + 1);
  return reply.send(request.method === "HEAD" ? undefined : audio.subarray(start, end + 1));
}
