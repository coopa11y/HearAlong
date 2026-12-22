import { constants } from "node:fs";
import { open } from "node:fs/promises";
import path from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import { config } from "./config.js";

export async function openBrowserAudio(filename: string) {
  if (!/^[a-f0-9]{64}\.m4a$/.test(filename)) throw new Error("Invalid audio cache key.");
  const handle = await open(
    path.join(config.browserAudioRoot, filename),
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size <= 0 || (process.getuid && info.uid !== process.getuid())) {
      throw new Error("Invalid audio cache file.");
    }
    return { handle, size: info.size };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function audioRange(range: string | undefined, size: number): { start: number; end: number } | null {
  if (!range) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start >= size || end < start) return null;
  return { start, end };
}

export async function sendBrowserAudio(
  opened: Awaited<ReturnType<typeof openBrowserAudio>>,
  request: FastifyRequest,
  reply: FastifyReply,
) {
  const range = audioRange(request.headers.range, opened.size);
  reply.type("audio/mp4").header("Cache-Control", "private, no-store").header("Accept-Ranges", "bytes");
  if (!range) {
    await opened.handle.close();
    return reply.code(416).header("Content-Range", `bytes */${opened.size}`).send();
  }
  if (request.headers.range)
    reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${opened.size}`);
  reply.header("Content-Length", range.end - range.start + 1);
  if (request.method === "HEAD") {
    await opened.handle.close();
    return reply.send();
  }
  return reply.send(opened.handle.createReadStream(range));
}
