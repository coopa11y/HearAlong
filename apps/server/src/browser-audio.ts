import { createHash } from "node:crypto";
import { mkdtemp, open, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { createWriteStream } from "node:fs";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "./config.js";
import { companionInput, type ResolvedAudio } from "./companion-inputs.js";
import { WorkLimit } from "./work-limit.js";
import {
  browserAudioInfo,
  browserAudioOutputLimit,
  makeBrowserAudioSpace,
  verifyBrowserAudioRoot,
} from "./browser-audio-cache.js";
import { localMediaInputOptions } from "./media.js";
import { mediaProcess } from "./media-transport.js";
import { mediaGeneration, verifyMediaGeneration } from "./media-generation.js";

const conversions = new WorkLimit(2, 1);
const preparations = new Map<string, { promise: Promise<string>; abort: AbortController; listeners: number }>();
let publication = Promise.resolve();

export function browserAudioCommandArguments(sourcePath: string, streamIndex: number, targetPath: string): string[] {
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    ...localMediaInputOptions,
    "-i",
    sourcePath,
    "-map",
    `0:${streamIndex}`,
    "-vn",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-movflags",
    "+faststart",
    "-f",
    "mp4",
    "-fs",
    String(browserAudioOutputLimit()),
    targetPath,
  ];
}

async function prepare(
  filename: string,
  sourcePath: string,
  streamIndex: number,
  generation: string,
  signal: AbortSignal,
): Promise<string> {
  await verifyBrowserAudioRoot();
  const targetPath = path.join(config.browserAudioRoot, filename);
  if (await browserAudioInfo(filename, true)) return filename;
  await makeBrowserAudioSpace(browserAudioOutputLimit() * 2);
  const scratch = await mkdtemp(path.join(config.browserAudioRoot, ".stage-"));
  const temporaryPath = path.join(scratch, "audio.m4a");
  try {
    signal.throwIfAborted();
    const decoded = mediaProcess(
      { type: "convert", input: sourcePath, stream: streamIndex },
      config.ffmpegPath,
      [],
      10 * 60_000,
      signal,
    );
    let bytes = 0;
    const bounded = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length;
        if (bytes >= browserAudioOutputLimit() - 16_384)
          callback(new Error("Browser audio exceeded its conversion size budget."));
        else callback(null, chunk);
      },
    });
    await pipeline(decoded, bounded, createWriteStream(temporaryPath, { flags: "wx", mode: 0o600 }), { signal });
    signal.throwIfAborted();
    const result = await stat(temporaryPath);
    if (!result.size || result.size >= browserAudioOutputLimit() - 16_384)
      throw new Error("Browser audio exceeded its conversion size budget.");
    const staged = await open(temporaryPath, "r");
    try {
      const header = Buffer.alloc(8);
      if ((await staged.read(header, 0, 8, 0)).bytesRead !== 8 || header.toString("ascii", 4) !== "ftyp") {
        throw new Error("The isolated converter did not produce an MP4 audio file.");
      }
    } finally {
      await staged.close();
    }
    const commit = publication.then(async () => {
      signal.throwIfAborted();
      await makeBrowserAudioSpace(0, true);
      await verifyMediaGeneration(sourcePath, generation);
      await rename(temporaryPath, targetPath);
    });
    publication = commit.catch(() => undefined);
    await commit;
    return filename;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

export async function ensureBrowserAudio(
  source: ResolvedAudio,
  requestedStreamIndex?: number,
  owner = "audio",
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  if (!source.available || !source.path || source.streamIndex === null) {
    throw new Error(source.reason ?? "Audio description is unavailable.");
  }
  const input = companionInput(source, requestedStreamIndex);
  if (!input) throw new Error("The requested companion audio track is not available.");
  const { path: sourcePath, streamIndex } = input;
  const generation = input.generation ?? (await mediaGeneration(sourcePath));
  if (input.generation) await verifyMediaGeneration(sourcePath, generation);
  const key = JSON.stringify([generation, streamIndex]);
  const filename = `${createHash("sha256").update(key).digest("hex")}.m4a`;
  signal?.throwIfAborted();
  if (await browserAudioInfo(filename, true)) return filename;
  let preparation = preparations.get(filename);
  if (!preparation) {
    const abort = new AbortController();
    const promise = conversions
      .run(owner, () => prepare(filename, sourcePath, streamIndex, generation, abort.signal))
      .finally(() => preparations.delete(filename));
    preparation = { promise, abort, listeners: 0 };
    preparations.set(filename, preparation);
  }
  const active = preparation;
  active.listeners++;
  let cancel: (() => void) | undefined;
  try {
    if (!signal) return await active.promise;
    const aborted = new Promise<never>((_, reject) => {
      cancel = () => reject(signal.reason);
      if (signal.aborted) cancel();
      else signal.addEventListener("abort", cancel, { once: true });
    });
    return await Promise.race([active.promise, aborted]);
  } finally {
    if (cancel) signal?.removeEventListener("abort", cancel);
    if (--active.listeners === 0 && signal?.aborted) active.abort.abort();
  }
}
