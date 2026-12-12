import { realpath, stat } from "node:fs/promises";
import path from "node:path";
import { isDescribedTrack, languageKey, type AudioStreamOption, type PreparationTrack } from "@hearalong/shared";
import type { FastifyReply } from "fastify";
import { config } from "./config.js";
import { loadAlignedAudioReceipt } from "./receipts.js";
import { MediaBusyError, WorkLimit } from "./work-limit.js";
import { mediaProcess } from "./media-transport.js";
import { combineCompanionInputs, companionInput, type ResolvedAudio } from "./companion-inputs.js";
import { mediaServerKey } from "./media-server-scope.js";
import { ProbeMetadataCache } from "./probe-metadata-cache.js";
export type { ResolvedAudio } from "./companion-inputs.js";

const probes = new WorkLimit(6, 3);
const streams = new WorkLimit(4, 1);
export const localMediaInputOptions = [
  "-protocol_whitelist", "file,pipe",
  "-format_whitelist", "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi,mpegts,mpeg,mp3,flac,wav,ogg,aac,ac3,eac3,asf,aiff,ape",
];

interface ProbeStream {
  index: number;
  codec_type?: string;
  codec_name?: string;
  tags?: Record<string, string>;
  disposition?: Record<string, number>;
}

interface ProbeResult {
  streams?: ProbeStream[];
}
const probeMetadata = new ProbeMetadataCache<ProbeStream[]>();

function root(value: string): string {
  return value.endsWith("/") ? value : `${value}/`;
}

function safePathUnder(root: string, relativePath: string): string | null {
  const target = path.posix.join(root, relativePath);
  return target.startsWith(root) ? target : null;
}

export function localMediaPath(mediaPath: string, mappings = config.mediaPathMappings): string | null {
  const entry = mappings.filter((mapping) => mediaPath.startsWith(root(mapping.embyPath)))
    .sort((left, right) => right.embyPath.length - left.embyPath.length)[0];
  if (entry) return safePathUnder(root(entry.containerPath), mediaPath.slice(root(entry.embyPath).length));
  // Existing deployments may report a path already shared by both containers.
  return mappings.some((mapping) => mediaPath.startsWith(root(mapping.containerPath))) ? mediaPath : null;
}

export function overlayPathFor(normalPath: string, mappings = config.companionPathMappings): string | null {
  let source = "";
  let target = "";
  let conflicting = false;
  for (const mapping of mappings) {
    const normalRoot = root(path.posix.normalize(mapping.normalPath));
    if (!normalPath.startsWith(normalRoot)) continue;
    const destination = root(path.posix.normalize(mapping.companionPath));
    if (normalRoot.length > source.length) {
      source = normalRoot;
      target = destination;
      conflicting = false;
    } else if (normalRoot === source && target !== destination) conflicting = true;
  }
  return source && !conflicting ? safePathUnder(target, normalPath.slice(source.length)) : null;
}

export const probeArguments = (filename: string) => ["-v", "error", ...localMediaInputOptions, "-show_format", "-show_streams", "-of", "json", filename];

function runProbe(filename: string, owner: string): Promise<ProbeResult> {
  return probes.run(owner, async () => {
    const output = mediaProcess({ type: "probe", input: filename }, config.ffprobePath, probeArguments(filename), 20_000);
    const parts: Buffer[] = [];
    let size = 0;
    for await (const part of output) {
      size += part.length;
      if (size > 2 * 1024 * 1024) throw new Error("The decoder returned oversized media metadata.");
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as ProbeResult;
  });
}

export function selectAdStream(streams: ProbeStream[]): ProbeStream | null {
  const audio = streams.filter((stream) => stream.codec_type === "audio");
  const ranked = audio
    .map((stream) => {
      const title = stream.tags?.title ?? "";
      const visualImpaired = stream.disposition?.visual_impaired === 1;
      const titleMatches = isDescribedTrack(title);
      return { stream, score: (visualImpaired ? 4 : 0) + (titleMatches ? 2 : 0) };
    })
    .sort((left, right) => right.score - left.score);
  const best = ranked[0];
  if (!best || (best.score === 0 && audio.length > 1)) {
    return null;
  }
  return best.stream;
}

function probeAudioStreamOptions(streams: ProbeStream[]): AudioStreamOption[] {
  return streams
    .filter((stream) => stream.codec_type === "audio")
    .map((stream) => {
      const title = stream.tags?.title ?? "";
      const language = stream.tags?.language ?? null;
      const audioDescription = isDescribedTrack(title, stream.disposition?.visual_impaired === 1);
      return {
        index: stream.index,
        label: title || `${language ?? "Unknown language"} ${stream.codec_name?.toUpperCase() ?? "audio"}`,
        language,
        audioDescription,
      };
    });
}

export async function resolveCompanionAudio(normalPath: string, owner = "catalog"): Promise<ResolvedAudio> {
  const policy = {
    mappings: config.mediaPathMappings, overlayMappings: config.companionPathMappings, allowLegacyOverlay: !mediaServerKey(),
    sources: config.companionAudioSources, standalone: config.companionAudioSource === "standalone-audio",
    alignedRoot: config.alignedAudioRoot, confidence: config.preparationMinimumConfidence,
  };
  const { mappings, sources, overlayMappings } = policy;
  const mapped = localMediaPath(normalPath, mappings);
  const localPath = mapped && await readableCandidate([mapped], mappings.map(mapping => root(mapping.containerPath)));
  const groups: Parameters<typeof combineCompanionInputs>[0] = [];
  if (!localPath) return combineCompanionInputs(groups, "The primary file is unavailable through this server’s media paths.", "error");
  const failure: { reason: string; outcome: "missing" | "review" | "error" } = {
    reason: "No companion tracks were found in the enabled sources.", outcome: "missing",
  };
  function unavailable(outcome: "review" | "error", reason: string) {
    if (failure.outcome !== "error") Object.assign(failure, { outcome, reason });
  }
  const tryProbe = async (kind: (typeof groups)[number]["kind"], target: string, title?: string, track?: PreparationTrack) => {
    try {
      const probeConfiguration = JSON.stringify([config.ffprobePath, process.env.HEARALONG_DECODER_SOCKET, process.env.HEARALONG_DECODER_MODE]);
      const options = await probeMetadata.read(target, probeConfiguration, async () => {
        const result = (await runProbe(target, owner)).streams ?? [];
        return result.filter(stream => stream.codec_type === "audio").map(stream => ({
          index: stream.index, codec_type: "audio", ...(stream.codec_name ? { codec_name: stream.codec_name } : {}),
          tags: { title: stream.tags?.title?.slice(0, 256) ?? "", language: stream.tags?.language?.slice(0, 64) ?? "" },
          disposition: { visual_impaired: stream.disposition?.visual_impaired ?? 0 },
        }));
      });
      const streams = probeAudioStreamOptions(options);
      const described = streams.find(stream => stream.audioDescription);
      const verified = track
        ? streams.find(stream => languageKey(stream.language) === languageKey(track.language) && stream.audioDescription === (track.kind === "description"))
        : streams.find(stream => stream.index === selectAdStream(options)?.index);
      const preferred = kind === "prepared" ? verified
        : described ?? (kind === "embedded" ? (streams.length > 1 ? streams[1] : undefined) : streams[0]);
      if (preferred) groups.push({ kind, path: target, preferred: preferred.index, title: title ?? preferred.label, streams });
      else if (kind === "prepared") unavailable("review", "The prepared audio does not contain its verified track.");
    } catch (error) {
      if (error instanceof MediaBusyError) throw error;
      unavailable("error", "An enabled companion source could not be read.");
    }
  };
  if (sources.prepared) {
    const prepared = await loadAlignedAudioReceipt(localPath, policy.alignedRoot, policy.confidence, mappings);
    if (prepared.status === "ready") await tryProbe("prepared", prepared.audioPath, prepared.receipt.streamTitle, prepared.receipt.preparationTrack);
    else if (prepared.status === "invalid") unavailable("review", prepared.reason);
  }
  if (sources.embedded) await tryProbe("embedded", localPath);
  if (sources.separate) {
    const mapped = overlayPathFor(localPath, overlayMappings)
      ?? (policy.allowLegacyOverlay ? overlayPathFor(normalPath, overlayMappings) : null);
    if (mapped) {
      const stem = mapped.slice(0, mapped.length - path.posix.extname(mapped).length);
      const choices = policy.standalone
        ? [".mka", ".m4a", ".aac", ".flac", ".wav", ".mp3", ".ogg"].map(ext => stem + ext).concat(mapped)
        : [mapped];
      const target = await readableCandidate(choices, overlayMappings.map(mapping => root(mapping.companionPath)),
        () => unavailable("error", "An enabled companion source is inaccessible."));
      if (target && target !== localPath) await tryProbe("separate", target);
    }
  }
  return combineCompanionInputs(groups, failure.reason, failure.outcome);
}

async function readableCandidate(paths: string[], allowedRoots: string[], inaccessible = () => {}): Promise<string | undefined> {
  for (const candidate of paths) {
    try {
      const target = await realpath(candidate);
      if (allowedRoots.some(directory => target.startsWith(directory)) && (await stat(target)).isFile()) return target;
      inaccessible();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") inaccessible();
    }
  }
}

export function streamAudio(
  reply: FastifyReply,
  source: ResolvedAudio,
  startMs: number,
  requestedStreamIndex?: number,
  owner = "stream",
): void {
  if (!source.available || !source.path || source.streamIndex === null) {
    reply.code(404).send({ error: source.reason ?? "Companion audio is unavailable." });
    return;
  }
  const input = companionInput(source, requestedStreamIndex);
  if (!input) {
    reply.code(400).send({ error: "The requested companion audio track is not available." });
    return;
  }
  const release = streams.take(owner);
  let child;
  try {
    child = mediaProcess({ type: "stream", input: input.path, stream: input.streamIndex, start: startMs },
      config.ffmpegPath, audioCommandArguments(input.path, input.streamIndex, startMs), 6 * 60 * 60_000);
  } catch (error) { release(); throw error; }
  child.once("close", release);
  reply.header("Content-Type", "audio/mpeg");
  reply.header("Cache-Control", "no-store");
  reply.send(child);
  reply.raw.once("close", () => child.destroy());
}

export function audioCommandArguments(path: string, streamIndex: number, startMs: number): string[] {
  const startSeconds = Math.max(0, startMs / 1000).toFixed(3);
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-readrate",
    "1",
    "-readrate_initial_burst",
    "5",
    "-ss",
    startSeconds,
    ...localMediaInputOptions,
    "-i",
    path,
    "-map",
    `0:${streamIndex}`,
    "-vn",
    "-c:a",
    "libmp3lame",
    "-b:a",
    "192k",
    "-f",
    "mp3",
    "pipe:1",
  ];
}
