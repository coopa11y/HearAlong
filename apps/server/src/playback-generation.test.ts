import { mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ManagedAccount } from "@hearalong/shared";
import { config } from "./config.js";
import { mediaGeneration } from "./media-generation.js";
import { playbackIdentity } from "./playback-edition.js";
import { receiver, receiverTarget } from "./playback-test-support.js";
import { audioGeneration } from "./playback-generation.js";
import { registerPlaybackRoutes } from "./playback-routes.js";
import type { StatusWithSource } from "./status.js";

const cache = config.browserAudioRoot;
const filename = "c".repeat(64) + ".m4a";
const owner: ManagedAccount = {
  id: "admin",
  username: "Admin",
  role: "admin",
  enabled: true,
  owner: true,
  embyUserId: null,
  embyDeviceId: null,
  grantSource: null,
};
const session = receiver("tv", "movie");
const query = "?sessionId=tv&itemId=movie&streamIndex=2";
const direct = "/api/audio/file.m4a" + query;
const playlist = "/api/audio/playlist.m3u8" + query;
let scratch: string;
let path: string;
let app: FastifyInstance;
const convert = vi.fn(async () => Buffer.from("original"));
const prepare = vi.fn(async () => filename);

async function snapshot(): Promise<StatusWithSource> {
  const input = { path, streamIndex: 2, generation: await mediaGeneration(path) };
  const audio = { available: true, streamIndex: 2, streamTitle: "Fixture", reason: null, streams: [] };
  return {
    sampledAt: performance.now(),
    status: {
      sessionId: "tv",
      state: "ready",
      checkedAt: new Date().toISOString(),
      deviceName: "TV",
      availableSessions: [],
      nowPlaying: {
        id: "movie",
        title: "Movie",
        subtitle: null,
        seriesName: null,
        durationMs: 50000,
        paused: false,
        positionMs: 100,
      },
      televisionAudio: { selectedIndex: 1, streams: [] },
      companionAudio: audio,
      playbackTarget: await receiverTarget(session),
    },
    source: { ...audio, path, inputs: new Map([[2, input]]) },
    playbackIdentity: playbackIdentity(session),
  };
}

async function replace() {
  await writeFile(path + ".new", "other");
  await rename(path + ".new", path);
}

beforeEach(async () => {
  app = Fastify();
  scratch = await realpath(await mkdtemp(join(tmpdir(), "hearalong-generation-")));
  path = join(scratch, "private-companion.mka");
  await writeFile(path, "first");
  await writeFile(join(scratch, filename), "original");
  Object.defineProperty(config, "browserAudioRoot", { value: scratch });
  registerPlaybackRoutes(
    app,
    { account: () => owner },
    {
      currentStatus: snapshot,
      activePlaybackSessions: async () => [{ ...session, sampledAt: performance.now() }],
      ensureBrowserAudio: prepare,
      browserAudioSegment: convert,
      controlSession: vi.fn(),
      prepareTelevisionAudio: vi.fn(),
      streamAudio: vi.fn(),
      verifiedEmbyUser: vi.fn(),
    },
  );
});

afterEach(async () => {
  await app.close();
  Object.defineProperty(config, "browserAudioRoot", { value: cache });
  vi.clearAllMocks();
  await rm(scratch, { recursive: true, force: true });
});

async function segmentLink() {
  const result = await app.inject(playlist);
  expect(result.statusCode).toBe(200);
  expect(result.body).not.toContain("private-companion");
  return result.body.split("\n").find(line => line.startsWith("/api/audio/segment.ts"))!;
}

it("binds seekable bytes and playlist links to one file generation, even for same-size replacements", async () => {
  const segment = await segmentLink();
  const first = await app.inject({ url: direct, headers: { range: "bytes=0-2" } });
  expect(first.statusCode).toBe(206);
  expect(first.body).toBe("ori");
  const tag = String(first.headers.etag);
  const token = audioGeneration((await snapshot()).source.inputs!.get(2));
  expect(tag).toMatch(/^"[a-f0-9]{64}"$/);
  expect(tag).toBe('"' + token + '"');
  const pinned = direct + "&generation=" + token;
  const headers = { range: "bytes=3-5" };
  const resume = { ...headers, "if-range": tag };
  expect((await app.inject({ url: direct, headers: resume })).body).toBe("gin");
  expect((await app.inject({ url: pinned, headers })).body).toBe("gin");
  expect((await app.inject({ url: direct, headers })).statusCode).toBe(409);
  await replace();
  for (const response of [
    await app.inject(segment),
    await app.inject({ url: direct, headers: resume }),
    await app.inject({ url: pinned, headers }),
  ]) {
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toContain("Rejoin");
    expect(response.body).not.toContain("private-companion");
  }
  expect(convert).not.toHaveBeenCalled();
  expect(prepare).toHaveBeenCalledTimes(3);
  expect(await segmentLink()).not.toEqual(segment);
});

it.each(["file", "segment"])("withholds %s audio replaced during conversion", async mode => {
  if (mode === "file")
    prepare.mockImplementationOnce(async () => {
      await replace();
      return filename;
    });
  else
    convert.mockImplementationOnce(async () => {
      await replace();
      return Buffer.from("changed");
    });
  const result = await app.inject(mode === "file" ? direct : await segmentLink());
  expect(result.statusCode).toBe(409);
  expect(result.json().error).toContain("Rejoin");
  expect(result.body).not.toContain("private-companion");
});
