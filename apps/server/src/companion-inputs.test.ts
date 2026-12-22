import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { realpath, stat } from "node:fs/promises";
import { PassThrough } from "node:stream";
import { companionAudioSources } from "@hearalong/shared";
import { applyPersistentRuntime } from "./config.js";
import { combineCompanionInputs, companionInput } from "./companion-inputs.js";
import { resolveCompanionAudio } from "./media.js";
import { loadAlignedAudioReceipt } from "./receipts.js";
import { mediaProcess } from "./media-transport.js";
import { withMediaServer } from "./media-server-scope.js";
import { SetupStore } from "./setup/store.js";

vi.mock("./receipts.js", () => ({ loadAlignedAudioReceipt: vi.fn() }));
vi.mock("./media-transport.js", () => ({ mediaProcess: vi.fn() }));
vi.mock("node:fs/promises", async importOriginal => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  realpath: vi.fn(),
  stat: vi.fn(),
}));
beforeEach(() => vi.mocked(stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof stat>>));
afterEach(() => {
  applyPersistentRuntime({
    companionAudioSource: "embedded",
    companionAudioSources: undefined,
    mediaPathMappings: [],
    companionAudioPathMappings: [],
  });
  vi.resetAllMocks();
});

it("preserves legacy defaults", () => {
  expect(companionAudioSources("embedded")).toEqual({ embedded: true, prepared: true, separate: false });
  expect(companionAudioSources("separate-library")).toEqual({ embedded: false, prepared: true, separate: true });
});

it("distinguishes colliding stream indices without accepting an arbitrary stream", () => {
  const streams = [{ index: 1, label: "Spanish", language: "spa", audioDescription: false }];
  const resolved = combineCompanionInputs(
    [
      { kind: "prepared", path: "/output/audio.mka", preferred: 1, title: "Prepared track", streams },
      { kind: "embedded", path: "/media/video.mkv", preferred: 1, title: "Embedded track", streams },
    ],
    "No tracks",
  );
  expect(resolved.streams.map(track => track.label)).toEqual(["Spanish (Prepared)", "Spanish (In media file)"]);
  expect(companionInput(resolved)).toEqual({ path: "/output/audio.mka", streamIndex: 1 });
  expect(companionInput(resolved, 100_001)).toEqual({ path: "/media/video.mkv", streamIndex: 1 });
  expect(companionInput(resolved, 2)).toBeUndefined();
});

it("resolves enabled sources to distinct paths and original indices", async () => {
  const media = "/media",
    external = "/separate";
  const main = "/media/test.mkv";
  const separate = "/separate/test.mka";
  const prepared = "/output/prepared.mka";
  vi.mocked(realpath).mockImplementation(async filename => {
    if (filename === main || filename === separate || filename === prepared) return filename;
    throw new Error("not found");
  });
  const sources = { embedded: true, prepared: true, separate: true };
  applyPersistentRuntime({
    companionAudioSource: "standalone-audio",
    companionAudioSources: sources,
    mediaPathMappings: [{ embyPath: "/server", containerPath: media, readable: true }],
    companionAudioPathMappings: [{ normalPath: media, companionPath: external }],
  });
  vi.mocked(loadAlignedAudioReceipt).mockResolvedValue({
    status: "ready",
    audioPath: prepared,
    receipt: { streamTitle: "Verified companion" },
  } as Awaited<ReturnType<typeof loadAlignedAudioReceipt>>);
  vi.mocked(mediaProcess).mockImplementation(hint => {
    const audio = { index: 1, codec_type: "audio", tags: { title: "Companion" } };
    const output = new PassThrough();
    output.end(
      JSON.stringify({
        streams: hint.input === main ? [audio, { ...audio, index: 2, tags: { title: "Spanish" } }] : [audio],
      }),
    );
    return output;
  });
  const result = await resolveCompanionAudio("/server/test.mkv");
  expect(companionInput(result)).toEqual({
    path: prepared,
    streamIndex: 1,
    generation: expect.stringMatching(/^[a-f0-9]{64}$/),
  });
  expect(companionInput(result, 100_002)).toEqual({ path: main, streamIndex: 2, generation: expect.any(String) });
  expect(companionInput(result, 200_001)).toEqual({ path: separate, streamIndex: 1, generation: expect.any(String) });
  expect(companionInput(result, 42)).toBeUndefined();
  applyPersistentRuntime({ companionAudioSources: { ...sources, prepared: false } });
  vi.mocked(loadAlignedAudioReceipt).mockClear();
  expect(companionInput(await resolveCompanionAudio("/server/test.mkv"))).toEqual({
    path: main,
    streamIndex: 2,
    generation: expect.any(String),
  });
  expect(loadAlignedAudioReceipt).not.toHaveBeenCalled();
});

it("does not match another server’s companion file by a colliding reported path", async () => {
  const id = "a1000000-1000-4000-8000-100000000001";
  const store = new SetupStore();
  store.configuration.mediaServers = [
    {
      id,
      url: "https://fixture.example",
      serverName: "Fixture",
      provider: "jellyfin",
      serverId: "fixture",
      access: store.configuration.access,
      mediaPaths: [{ embyPath: "/server", containerPath: "/second-media", readable: true }],
    },
  ];
  store.secrets.mediaServerKeys = { [id]: "fixture-key" };
  applyPersistentRuntime({
    companionAudioSource: "standalone-audio",
    companionAudioSources: { embedded: false, prepared: false, separate: true },
    companionAudioPathMappings: [{ normalPath: "/server", companionPath: "/first-companion" }],
  });
  vi.mocked(realpath).mockImplementation(async filename => String(filename));
  const lookup = () => withMediaServer(store, id, () => resolveCompanionAudio("/server/test.mkv"));
  expect((await lookup()).available).toBe(false);
  expect(mediaProcess).not.toHaveBeenCalled();
  expect(realpath).not.toHaveBeenCalledWith(expect.stringContaining("/first-companion"));
  applyPersistentRuntime({
    companionAudioPathMappings: [{ normalPath: "/second-media", companionPath: "/second-companion" }],
  });
  vi.mocked(mediaProcess).mockImplementation(() => {
    const output = new PassThrough();
    output.end(JSON.stringify({ streams: [{ index: 0, codec_type: "audio" }] }));
    return output;
  });
  expect(companionInput(await lookup())?.path).toBe("/second-companion/test.mka");
  vi.mocked(realpath).mockImplementationOnce(async () => {
    throw new Error("primary file missing");
  });
  expect((await lookup()).available).toBe(false);
  vi.mocked(stat).mockResolvedValueOnce({ isFile: () => false } as Awaited<ReturnType<typeof stat>>);
  expect((await lookup()).available).toBe(false);
});

it("serves a verified regular prepared track without marking it as described", async () => {
  applyPersistentRuntime({
    companionAudioSources: { embedded: false, prepared: true, separate: false },
    mediaPathMappings: [{ embyPath: "/server", containerPath: "/media", readable: true }],
  });
  vi.mocked(realpath).mockImplementation(async filename => String(filename));
  const receipt = { streamTitle: "Spanish Companion Audio", preparationTrack: { language: "spa", kind: "standard" } };
  vi.mocked(loadAlignedAudioReceipt).mockResolvedValue({
    status: "ready",
    audioPath: "/output/synthetic.mka",
    receipt,
  } as Awaited<ReturnType<typeof loadAlignedAudioReceipt>>);
  vi.mocked(mediaProcess).mockImplementation(() => {
    const output = new PassThrough();
    output.end(
      JSON.stringify({
        streams: [{ index: 0, codec_type: "audio", tags: { language: "spa", title: receipt.streamTitle } }],
      }),
    );
    return output;
  });
  const result = await resolveCompanionAudio("/server/video.mkv");
  expect(result.streams).toEqual([expect.objectContaining({ language: "spa", audioDescription: false })]);
  receipt.preparationTrack.language = "eng";
  expect((await resolveCompanionAudio("/server/video.mkv")).available).toBe(false);
});
