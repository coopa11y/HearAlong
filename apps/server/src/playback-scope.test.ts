import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import type { ManagedAccount } from "@hearalong/shared";
import { advanceMediaServerRevision } from "./config.js";
import { registerMediaServerScope } from "./media-server-scope.js";
import { playbackIdentity } from "./playback-edition.js";
import { receiver, receiverTarget } from "./playback-test-support.js";
import { registerPlaybackRoutes } from "./playback-routes.js";
import { transferPolicy } from "./playback-transfer.js";
import { SetupStore } from "./setup/store.js";
import type { StatusWithSource } from "./status.js";

const id = randomUUID();
const owner: ManagedAccount = {
  id: "admin",
  username: "Admin",
  role: "admin",
  enabled: true,
  owner: true,
  embyUserId: null,
  embyDeviceId: null,
};
const session = receiver("tv", "movie");
const audio = { available: true, streamIndex: 1, streamTitle: "Fixture", reason: null, streams: [] };
const status: StatusWithSource = {
  status: {
    state: "ready",
    sessionId: "tv",
    deviceName: "TV",
    availableSessions: [],
    checkedAt: new Date().toISOString(),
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
  },
  source: { ...audio, path: "/fixture" },
  playbackIdentity: playbackIdentity(session),
};
const originalInterval = transferPolicy.localInterval;

afterEach(() => {
  transferPolicy.localInterval = originalInterval;
  new SetupStore().applyRuntime();
});

function fixture() {
  session.sampledAt = performance.now();
  status.sampledAt = session.sampledAt;
  const store = new SetupStore();
  store.configuration.mediaServers = [
    {
      id,
      serverId: "other",
      provider: "jellyfin",
      url: "https://other.fixture",
      access: { ...store.configuration.access },
      serverName: "Other",
      mediaPaths: [],
    },
  ];
  store.secrets.mediaServerKeys = { [id]: "fixture" };
  store.applyRuntime();
  const app = Fastify();
  registerMediaServerScope(app, store);
  const currentStatus = vi.fn(async (): Promise<StatusWithSource> => ({
    ...status,
    status: { ...status.status, playbackTarget: await receiverTarget(session) },
  }));
  const media = new PassThrough();
  registerPlaybackRoutes(
    app,
    { account: () => owner },
    {
      currentStatus,
      activePlaybackSessions: async () => [session],
      ensureBrowserAudio: vi.fn(),
      controlSession: vi.fn(),
      prepareTelevisionAudio: vi.fn(),
      verifiedEmbyUser: vi.fn(),
      streamAudio(reply) {
        void reply.send(media);
      },
    },
  );
  function edit(which: string) {
    const mediaPaths = [{ embyPath: "/provider", containerPath: "/updated", readable: true }];
    if (which === id) {
      store.configuration.mediaServers![0]!.mediaPaths = mediaPaths;
      advanceMediaServerRevision(id);
    } else {
      if (which === "shared") store.configuration.companionAudio.source = "standalone-audio";
      else {
        store.configuration.mediaPaths = mediaPaths;
        store.configuration.access.allowAllDevices = false;
      }
      store.applyRuntime();
    }
  }
  return { app, currentStatus, media, edit };
}

it.each([
  [id, "default", 200],
  ["default", id, 200],
  [id, id, 403],
  ["default", "default", 403],
  [id, "shared", 403],
  ["default", "shared", 403],
] as const)("checks a delayed read on %s after saving %s", async (server, edited, expected) => {
  const { app, currentStatus, edit } = fixture();
  currentStatus.mockImplementationOnce(async () => {
    await Promise.resolve();
    edit(edited);
    return status;
  });
  try {
    expect((await app.inject("/api/session?server=" + server)).statusCode).toBe(expected);
  } finally {
    await app.close();
  }
});

it.each([
  [id, "default"],
  ["default", id],
])("keeps live audio on %s while saving %s", async (server, edited) => {
  const { app, media, edit } = fixture();
  transferPolicy.localInterval = 5;
  try {
    const sending = new Promise<void>(resolve => media.once("resume", resolve));
    const result = app.inject("/api/audio?server=" + server).then(
      response => response.body,
      () => "interrupted",
    );
    await sending;
    media.write("before");
    edit(edited);
    await delay(25);
    media.end("after");
    expect(await result).toBe("beforeafter");
  } finally {
    media.destroy();
    await app.close();
  }
});
