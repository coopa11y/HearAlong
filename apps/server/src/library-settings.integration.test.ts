import { describe, expect, it } from "vitest";
import { serverFixture } from "./media-server-test-support.js";

describe("competing library schedule edits", () => {
  const fixture = serverFixture();
  it("rejects stale edits without overwriting an acknowledged schedule, including after restart", async () => {
    const write = (minutes: unknown, previous?: number) =>
      fixture.app.inject({
        url: "/api/setup/library",
        method: "POST",
        headers: { cookie: fixture.owner, ...(previous !== undefined ? { "if-match": `"library-${previous}"` } : {}) },
        payload: { refreshIntervalMinutes: minutes },
      });
    expect((await write(60)).statusCode).toBe(409);
    for (const invalid of [31, "", false, null, [60]]) {
      expect((await write(invalid, 360)).json().code).toBe("invalid_schedule");
      expect(fixture.store.configuration.library.refreshIntervalMinutes).toBe(360);
    }
    expect((await write(60, 360)).statusCode).toBe(200);
    await fixture.restart();
    const conflict = await write(1440, 360);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ code: "settings_changed", error: expect.stringContaining("Reload") });
    expect(fixture.store.configuration.library.refreshIntervalMinutes).toBe(60);
    expect((await write(0, 60)).statusCode).toBe(200);
    const competing = await Promise.all([write(60, 0), write(720, 0)]);
    expect(competing.map(result => result.statusCode).sort()).toEqual([200, 409]);
    const winner = competing[0].statusCode === 200 ? 60 : 720;
    expect(fixture.store.configuration.library.refreshIntervalMinutes).toBe(winner);
    expect(competing.find(result => result.statusCode === 409)?.json().code).toBe("settings_changed");
  });
});
