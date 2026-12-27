import { localMediaInputOptions } from "./media.js";
import type { MediaOperation } from "./media-transport.js";

// 450 AAC-LC frames at 48 kHz. Keeping boundaries on the AAC frame grid
// avoids accumulating rounding errors across independently encoded chunks.
export const segmentMs = 9_600;
export const maxTimelineMs = 24 * 60 * 60 * 1_000;
export const maxSegmentBytes = 384 * 1_024;
export type SegmentJob = Extract<MediaOperation, { type: "segment" }>;

export function validSegmentTiming(start: number, duration: number): boolean {
  return (
    Number.isSafeInteger(start) &&
    start >= 0 &&
    start % segmentMs === 0 &&
    Number.isSafeInteger(duration) &&
    duration > 0 &&
    duration <= segmentMs &&
    start + duration <= maxTimelineMs
  );
}

export function segmentArguments({ input, stream, start, duration }: SegmentJob): string[] {
  // Give the encoder some context around the cut. Drop the priming/context
  // packets without modifying the AAC payload, leaving adjoining PTS ranges.
  const preroll = start === 0 ? 0 : 192;
  const first = preroll === 0 ? 1 : 10;
  const stop = first + Math.ceil((duration * 48) / 1024);
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    ...localMediaInputOptions,
    "-ss",
    ((start - preroll) / 1_000).toFixed(3),
    "-i",
    input,
    "-map",
    `0:${stream}`,
    "-vn",
    "-sn",
    "-dn",
    "-t",
    ((duration + preroll + 22) / 1_000).toFixed(3),
    "-af",
    "asetpts=PTS-STARTPTS",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "48000",
    "-ac",
    "2",
    "-bsf:a",
    `noise=amount=0:drop='lt(n,${first})+gte(n,${stop})'`,
    "-mpegts_copyts",
    "1",
    "-muxdelay",
    "0",
    "-muxpreload",
    "0",
    "-output_ts_offset",
    ((start - preroll) / 1_000).toFixed(3),
    "-f",
    "mpegts",
    "pipe:1",
  ];
}
