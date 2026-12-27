import { describe, expect, it, vi } from "vitest";
import { serverFixture } from "./media-server-test-support.js";

describe("previous browser protocol", () => {
  const fixture = serverFixture();

  it("keeps reads compatible and refuses untargeted playback changes before and after restart", async () => {
    await fixture.store.save();
    for (let start = 0; start < 2; start++) {
      if (start) await fixture.restart();
      const headers = { cookie: fixture.owner };
      const get = async (url: string) => {
        const result = await fixture.app.inject({ url, headers });
        expect(result.statusCode).toBe(200);
        return result.json();
      };
      expect(await get("/api/setup/status")).toMatchObject({
        locked: false,
        mode: "ready",
        draft: { emby: { apiKeyConfigured: true }, library: { refreshIntervalMinutes: 360 } },
      });
      expect(await get("/api/session")).toMatchObject({
        sessionId: "same-session",
        nowPlaying: { title: expect.any(String), paused: expect.any(Boolean) },
        televisionAudio: { streams: expect.any(Array) },
      });
      await fixture.catalogs.current().refresh();
      expect(await get("/api/library?limit=1")).toMatchObject({ items: expect.any(Array), total: expect.any(Number) });
      vi.mocked(fetch).mockClear();
      for (const [operation, payload] of [
        ["prepare", { streamIndex: 1 }],
        ["control", { command: "pause" }],
        ["control", { command: "unpause" }],
      ] as const) {
        const result = await fixture.app.inject({
          method: "POST",
          url: "/api/session/same-session/" + operation,
          headers,
          payload,
        });
        expect([400, 409]).toContain(result.statusCode);
        expect(result.json().error).toMatch(/reload|refresh/i);
      }
      expect(vi.mocked(fetch).mock.calls.filter(([, options]) => options?.method === "POST")).toEqual([]);
    }
  });
});
