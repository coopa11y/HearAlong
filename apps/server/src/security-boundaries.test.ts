import { EventEmitter } from "node:events";
import type { FastifyReply } from "fastify";
import { mkdtemp, readFile, rm, writeFile, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { embyConnection, providerFetch, readProviderBytes } from "./emby-connection.js";
import { transferPolicy, watchPlaybackTransfer } from "./playback-transfer.js";
import { config } from "./config.js";
import { makeBrowserAudioSpace, pinBrowserAudio } from "./browser-audio-cache.js";

afterEach(() => {
  vi.useRealTimers();
});

it.each(["emby", "jellyfin"] as const)(
  "requires an explicit exact outbound HTTP origin for %s regardless of ingress",
  async provider => {
    const fetcher = vi.fn(() => Promise.resolve(new Response("{}")));
    vi.stubGlobal("fetch", fetcher);
    try {
      for (const ingress of ["0", "1"]) {
        vi.stubEnv("HEARALONG_REQUIRE_HTTPS", ingress);
        vi.stubEnv("HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS", "http://private-media.example:8096");
        await expect(
          providerFetch(embyConnection(provider, "http://private-media.example:8097", "fixture-key"), "/System/Info"),
        ).rejects.toThrow(/exact HTTP origin/);
      }
      expect(fetcher).not.toHaveBeenCalled();
      await providerFetch(embyConnection(provider, "http://private-media.example:8096", "fixture-key"), "/System/Info");
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  },
);

describe("bounded provider responses", () => {
  it("rejects an oversized stream even when the response does not declare its size", async () => {
    const cancel = vi.fn();
    const input = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(8));
        controller.enqueue(new Uint8Array(8));
      },
      cancel,
    });
    await expect(readProviderBytes(new Response(input), 10)).rejects.toThrow(/byte limit/);
    expect(cancel).toHaveBeenCalled();
  });
});

describe("in-progress audio revocation", () => {
  it.each(["local", "upstream"])("terminates an open transfer after %s authorization is lost", async scope => {
    vi.useFakeTimers();
    const raw = Object.assign(new EventEmitter(), { writableFinished: false, destroy: vi.fn() });
    let allowed = true;
    const release = vi.fn();
    watchPlaybackTransfer(
      { raw } as unknown as FastifyReply,
      "fixture",
      () => scope !== "local" || allowed,
      async () => {
        if (scope === "upstream" && !allowed) throw new Error("Fixture session ended.");
      },
      release,
    );
    allowed = false;
    await vi.advanceTimersByTimeAsync(
      scope === "local" ? transferPolicy.localInterval : transferPolicy.upstreamInterval,
    );
    expect(raw.destroy).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });
});

it("evicts unused audio under a low quota but keeps a file with an active reader", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "hearalong-audio-cap-"));
  const current = "a".repeat(64) + ".m4a";
  const retired = "b".repeat(64) + ".m4a";
  const root = config.browserAudioRoot;
  Object.defineProperty(config, "browserAudioRoot", { value: directory });
  vi.stubEnv("HEARALONG_AUDIO_CACHE_BYTES", "32");
  vi.stubEnv("HEARALONG_AUDIO_MIN_FREE_BYTES", "1");
  const release = pinBrowserAudio(current);
  try {
    await writeFile(path.join(directory, current), Buffer.alloc(16, 1));
    await writeFile(path.join(directory, retired), Buffer.alloc(16, 2));
    await utimes(path.join(directory, current), new Date(10000), new Date(10000));
    await makeBrowserAudioSpace(16);
    expect(await readFile(path.join(directory, current))).toEqual(Buffer.alloc(16, 1));
    await expect(readFile(path.join(directory, retired))).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    release();
    Object.defineProperty(config, "browserAudioRoot", { value: root });
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
