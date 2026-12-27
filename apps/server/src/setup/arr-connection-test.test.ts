import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { testArrConnections } from "./arr-connection-test.js";
import { arrConnectionSettings } from "./arr-connections.js";

it("uses a separate, bounded test intake and returns only the two sanitized role results", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hearalong-arr-test-"));
  const intake = join(directory, "intake"),
    state = join(directory, "state");
  await Promise.all([mkdir(intake), mkdir(state)]);
  vi.stubEnv("HEARALONG_ARR_SETTINGS_DIR", intake);
  vi.stubEnv("HEARALONG_ARR_STATE_PATH", join(state, "automation.json"));
  const body = {
    kind: "sonarr",
    roles: {
      primary_sonarr: { endpoint: "http://sonarr:8989", libraryRoot: "/series", key: "" },
      ad_sonarr: { endpoint: "http://sonarr-ad:8989", libraryRoot: "/series", key: randomBytes(16).toString("hex") },
    },
  };
  const staged = join(intake, "test.json");
  const pulse = join(state, "arr-settings-heartbeat.json");
  try {
    await expect(testArrConnections(body, () => {})).rejects.toThrow("offline");
    await writeFile(pulse, JSON.stringify({ version: 1, timestamp: Date.now() }));
    await expect(testArrConnections(body, () => {})).rejects.toThrow("does not support");
    await writeFile(pulse, JSON.stringify({ version: 1, timestamp: Date.now(), connectionTest: true }));
    expect((await arrConnectionSettings()).canTest).toBe(true);
    await expect(testArrConnections({ ...body, roles: {} }, () => {})).rejects.toThrow("complete Arr pair");
    const refuse = () => {
      throw new Error("session revoked");
    };
    await expect(testArrConnections(body, refuse)).rejects.toThrow("session revoked");
    await expect(readFile(staged)).rejects.toHaveProperty("code", "ENOENT");

    const guard = vi.fn();
    const test = testArrConnections(body, guard);
    await expect(testArrConnections(body, guard)).rejects.toThrow("already in progress");
    const request = await vi.waitFor(async () => JSON.parse(await readFile(staged, "utf8")));
    const result = join(state, "arr-test-result.json");
    await writeFile(result, JSON.stringify({ revision: "unrelated", statuses: { primary_sonarr: "unavailable" } }));
    await unlink(staged);
    await writeFile(
      result,
      JSON.stringify({
        revision: request.revision,
        statuses: {
          primary_sonarr: "passed",
          ad_sonarr: "authentication",
          ad_radarr: "passed",
        },
        key: body.roles.ad_sonarr.key,
      }),
    );
    expect(await test).toEqual({
      results: [
        { role: "primary_sonarr", status: "passed" },
        { role: "ad_sonarr", status: "authentication" },
      ],
    });
    expect(guard).toHaveBeenCalledTimes(2);
    expect((await arrConnectionSettings()).pendingRevision).toBeNull();
    await expect(readFile(join(intake, "pending.json"))).rejects.toHaveProperty("code", "ENOENT");
    await expect(readFile(join(state, "arr-settings-result.json"))).rejects.toHaveProperty("code", "ENOENT");
  } finally {
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});
