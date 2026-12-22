import { chmod, lstat, mkdir, mkdtemp, readdir, realpath, rm, unlink } from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { config } from "./config.js";
import { audioCommandArguments, probeArguments } from "./media.js";
import { browserAudioCommandArguments } from "./browser-audio.js";
import { browserAudioOutputLimit } from "./browser-audio-cache.js";
import { localMediaProcess, type MediaOperation } from "./media-transport.js";
import { WorkLimit } from "./work-limit.js";
import { segmentArguments, validSegmentTiming } from "./audio-segment-format.js";

const socket = process.env.HEARALONG_DECODER_SOCKET;
if (!socket || !path.isAbsolute(socket)) throw new Error("The isolated decoder requires an absolute socket path.");
const inputRoots = (process.env.HEARALONG_DECODER_INPUT_ROOTS ?? "")
  .split(":")
  .filter(Boolean)
  .map(root => path.resolve(root));
if (!inputRoots.length || inputRoots.includes("/"))
  throw new Error("The isolated decoder needs explicit read-only media roots.");
const concurrency = new WorkLimit(6, 6);
const conversions = new WorkLimit(2, 2);
const staging = path.resolve(process.env.HEARALONG_DECODER_STAGING ?? "/decoder-work");
await mkdir(staging, { recursive: true, mode: 0o700 });
if ((await realpath(staging)) !== staging) throw new Error("The decoder staging root must not follow links.");
for (const entry of await readdir(staging, { withFileTypes: true })) {
  if (entry.isDirectory() && /^\.stage-[\w-]{6}$/.test(entry.name))
    await rm(path.join(staging, entry.name), { recursive: true });
}
const audioTypes =
  /\.(?:mkv|mka|webm|mp4|m4v|m4a|mov|avi|mpg|mpeg|ts|m2ts|mp3|flac|wav|ogg|opus|aac|ac3|eac3|asf|aiff|ape)$/i;
const beneath = (folder: string, file: string) => file.startsWith(folder + path.sep);

async function readOperation(request: IncomingMessage): Promise<MediaOperation> {
  if (
    request.url !== "/decode" ||
    request.method !== "POST" ||
    !(Number(request.headers["content-length"]) > 0 && Number(request.headers["content-length"]) <= 8192)
  )
    throw new Error("Invalid decoder request.");
  const elements: Buffer[] = [];
  let count = 0;
  for await (const chunk of request) {
    count += chunk.length;
    if (count > 8192) throw new Error("Invalid decoder request size.");
    elements.push(chunk);
  }
  return JSON.parse(Buffer.concat(elements).toString("utf8")) as MediaOperation;
}

async function job(request: IncomingMessage): Promise<MediaOperation> {
  const value = await readOperation(request);
  if (!value || typeof value.input !== "string" || !path.isAbsolute(value.input) || !audioTypes.test(value.input))
    throw new Error("Invalid media input.");
  const input = await realpath(value.input);
  if (!inputRoots.some(root => beneath(root, input)) || !(await lstat(input)).isFile())
    throw new Error("Invalid media input root.");
  if (value.type === "probe") return { type: "probe", input };
  if (!("stream" in value) || !Number.isSafeInteger(value.stream) || value.stream < 0 || value.stream > 1024)
    throw new Error("Invalid audio stream selection.");
  if (value.type === "stream" && Number.isFinite(value.start) && value.start >= 0 && value.start <= 86_400_000) {
    return { type: "stream", input, stream: value.stream, start: value.start };
  }
  if (value.type === "segment" && validSegmentTiming(value.start, value.duration)) {
    return { type: "segment", input, stream: value.stream, start: value.start, duration: value.duration };
  }
  if (value.type === "convert" && !("output" in value)) return { type: "convert", input, stream: value.stream };
  throw new Error("Invalid media decoder operation.");
}

async function convert(
  op: Extract<MediaOperation, { type: "convert" }>,
  response: ServerResponse,
  signal: AbortSignal,
) {
  return conversions.run("decoder", async () => {
    const directory = await mkdtemp(path.join(staging, ".stage-"));
    const filename = path.join(directory, "audio.m4a");
    try {
      const result = localMediaProcess(
        config.ffmpegPath,
        browserAudioCommandArguments(op.input, op.stream, filename),
        600_000,
        signal,
      );
      for await (const _ of result) {
        /* FFmpeg writes to decoder-private staging. */
      }
      const info = await lstat(filename);
      if (!info.isFile() || info.size <= 0 || info.size >= browserAudioOutputLimit() - 16_384)
        throw new Error("Invalid conversion size.");
      response.writeHead(200, { "Content-Type": "audio/mp4", "Content-Length": info.size });
      await pipeline(createReadStream(filename), response, { signal });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

async function decode(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const abort = new AbortController();
  response.once("close", () => abort.abort());
  await concurrency.run("internal", async () => {
    const op = await job(request);
    if (op.type === "convert") return convert(op, response, abort.signal);
    const timeout = op.type === "probe" || op.type === "segment" ? 20_000 : 21_600_000;
    const args =
      op.type === "probe"
        ? probeArguments(op.input)
        : op.type === "segment"
          ? segmentArguments(op)
          : audioCommandArguments(op.input, op.stream, op.start);
    const output = localMediaProcess(
      op.type === "probe" ? config.ffprobePath : config.ffmpegPath,
      args,
      timeout,
      abort.signal,
    );
    response.writeHead(200, { "Content-Type": "application/octet-stream" });
    await pipeline(output, response);
  });
}

const old = await lstat(socket).catch((error: NodeJS.ErrnoException) => {
  if (error.code !== "ENOENT") throw error;
  return null;
});
if (old) {
  if (!old.isSocket() || (process.getuid && old.uid !== process.getuid()))
    throw new Error("The decoder socket path is occupied.");
  await unlink(socket);
}
const server = createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(204).end();
    return;
  }
  void decode(request, response).catch(() => {
    if (!response.headersSent) response.writeHead(400).end();
    else response.destroy();
  });
});
server.listen(socket, () => void chmod(socket, 0o600).catch(() => server.close()));
