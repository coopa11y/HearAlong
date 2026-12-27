import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import { segmentArguments, segmentMs, validSegmentTiming, type SegmentJob } from "./audio-segment-format.js";
import { browserAudioSegment, segmentPlaylist, timelineDuration } from "./browser-audio-segments.js";
import { mediaProcess } from "./media-transport.js";

vi.mock("./media-transport.js", () => ({ mediaProcess: vi.fn() }));

const chunk = Buffer.alloc(188 * 3);
chunk[0] = chunk[188] = chunk[376] = 0x47;

it("seeks before opening the input, bounds conversion, and keeps timestamps in the title timeline", () => {
  const start = 3_456_000;
  const job: SegmentJob = { type: "segment", input: "/media/example.ac3", stream: 0, start, duration: segmentMs };
  const args = segmentArguments(job);
  expect(args.indexOf("-ss")).toBeLessThan(args.indexOf("-i"));
  expect(args[args.indexOf("-ss") + 1]).toBe("3455.808");
  expect(args[args.indexOf("-t") + 1]).toBe("9.814");
  expect(args[args.indexOf("-bsf:a") + 1]).toContain("lt(n,10)+gte(n,460)");
  expect(validSegmentTiming(start, segmentMs)).toBe(true);
  expect(validSegmentTiming(start + 1, segmentMs)).toBe(false);
  expect(validSegmentTiming(start, segmentMs + 1)).toBe(false);
  expect(timelineDuration(86_400_001)).toBeUndefined();
  expect(timelineDuration(0)).toBeUndefined();
  expect(segmentPlaylist(9_601, undefined, String)).toContain("#EXTINF:0.001,\n1");
});

it("shares recent clips and re-encodes after the source changes", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "hearalong-segment-test-"));
  const input = path.join(directory, "fixture.ac3");
  const job: SegmentJob = { type: "segment", input, stream: 0, start: 0, duration: segmentMs };
  const decode = vi.mocked(mediaProcess);
  decode.mockImplementation(() => {
    const stream = new PassThrough();
    stream.end(chunk);
    return stream;
  });
  try {
    await writeFile(input, "test-source");
    const signal = new AbortController().signal;
    const outputs = await Promise.all([
      browserAudioSegment(job, "first", signal),
      browserAudioSegment(job, "second", signal),
    ]);
    expect(outputs).toEqual([chunk, chunk]);
    expect(decode).toHaveBeenCalledOnce();
    expect(await browserAudioSegment(job, "first", signal)).toEqual(chunk);
    expect(decode).toHaveBeenCalledOnce();
    await writeFile(input, "changed-test-source");
    expect(await browserAudioSegment(job, "first", signal)).toEqual(chunk);
    expect(decode).toHaveBeenCalledTimes(2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps recently used clips while evicting by byte budget before the entry limit", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "hearalong-segment-lru-"));
  const input = path.join(directory, "fixture.ac3");
  const largeClip = Buffer.alloc(188 * 2_000);
  largeClip[0] = largeClip[188] = 0x47;
  const decode = vi.mocked(mediaProcess);
  decode.mockClear().mockImplementation(() => {
    const stream = new PassThrough();
    stream.end(largeClip);
    return stream;
  });
  try {
    await writeFile(input, "large clips fixture");
    const signal = new AbortController().signal;
    const request = (index: number) =>
      browserAudioSegment(
        { type: "segment", input, stream: 0, start: index * segmentMs, duration: segmentMs },
        "fixture",
        signal,
      );
    const capacity = Math.floor((24 * 1024 ** 2) / largeClip.length);
    for (let index = 0; index < capacity; index++) await request(index);
    await request(0);
    await request(capacity);
    await request(0);
    expect(decode).toHaveBeenCalledTimes(capacity + 1);
    await request(1);
    expect(decode).toHaveBeenCalledTimes(capacity + 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
