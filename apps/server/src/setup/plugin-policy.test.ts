import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pluginActionError, readPluginSettings, setPluginEnabled } from "./plugin-policy.js";
import { initializePluginPolicy, readPluginPolicy } from "./plugin-policy-file.js";

describe("managed plugin lifecycle", () => {
  let root: string;
  let policy: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "hearalong-plugin-policy-"));
    policy = join(root, "policy", "plugins.json");
    await Promise.all(["prep", "arr"].map(role => mkdir(join(root, role))));
    vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", policy);
    vi.stubEnv("HEARALONG_PREPARATION_STATE_PATH", join(root, "prep", "remediation.json"));
    vi.stubEnv("HEARALONG_ARR_STATE_PATH", join(root, "arr", "automation.json"));
    vi.stubEnv("HEARALONG_OFFICIAL_PLUGINS", "");
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  async function pulse(role: "prep" | "arr", fields: Record<string, unknown> = {}) {
    return writeFile(
      join(root, role, "plugin-heartbeat.json"),
      JSON.stringify({
        version: 1,
        capability: role === "prep" ? "preparation" : role,
        id: `test.${role}`,
        timestamp: Date.now(),
        policyMode: "managed",
        installationId: (await readPluginPolicy(policy))?.installationId,
        ...fields,
      }),
    );
  }

  it("rejects missing, incompatible and offline plugins before any write", async () => {
    const guard = vi.fn();
    await initializePluginPolicy();
    const previous = await readFile(policy);
    for (const connection of ["missing", "incompatible", "offline"] as const) {
      if (connection === "incompatible") await pulse("prep", { version: 2 });
      if (connection === "offline") await pulse("prep", { timestamp: Date.now() - 30_000 });
      expect((await readPluginSettings()).plugins[0]).toMatchObject({ enabled: false, connection });
      await expect(setPluginEnabled("preparation", true, guard)).rejects.toThrow("Start a compatible plugin");
    }
    expect(guard).not.toHaveBeenCalled();
    expect(await readFile(policy)).toEqual(previous);
    await pulse("prep", { policyMode: "compose" });
    expect((await readPluginSettings()).plugins[0]).toMatchObject({ enabled: false, connection: "incompatible" });
    await expect(setPluginEnabled("preparation", true, guard)).rejects.toThrow("Start a compatible plugin");
  });

  it("persists independent approvals and allows revoking an offline plugin", async () => {
    await initializePluginPolicy();
    await Promise.all([pulse("prep"), pulse("arr")]);
    expect(await pluginActionError("preparation")).toMatch(/disabled/);
    await setPluginEnabled("preparation", true, () => {});
    expect(await pluginActionError("preparation")).toBeNull();
    expect(await pluginActionError("arr")).toMatch(/disabled/);
    await setPluginEnabled("arr", true, () => {});
    await pulse("prep", { timestamp: Date.now() - 30_000 });
    expect(await pluginActionError("preparation")).toMatch(/not connected/);
    await setPluginEnabled("preparation", false, () => {});
    expect(JSON.parse(await readFile(policy, "utf8"))).toMatchObject({
      version: 1,
      enabled: { preparation: false, arr: true },
    });
    expect(await pluginActionError("arr")).toBeNull();
    await expect(
      setPluginEnabled("arr", false, () => {
        throw new Error("Owner access changed");
      }),
    ).rejects.toThrow("Owner access changed");
    expect(await pluginActionError("arr")).toBeNull();
  });

  it("requires a host designation and matching built-in ID to display official support", async () => {
    await initializePluginPolicy();
    await Promise.all([pulse("prep", { id: "hearalong.preparation" }), pulse("arr", { id: "community.arr" })]);
    expect((await readPluginSettings()).plugins.map(plugin => plugin.support)).toEqual(["community", "community"]);
    vi.stubEnv("HEARALONG_OFFICIAL_PLUGINS", "preparation,arr");
    expect((await readPluginSettings()).plugins.map(plugin => plugin.support)).toEqual(["official", "community"]);
    await pulse("prep", { id: "hearalong.preparation", installationId: "a".repeat(32) });
    expect((await readPluginSettings()).plugins[0]).toMatchObject({ connection: "incompatible", support: null });
  });

  it("fails closed on corrupt managed policy but does not stop legacy Compose deployments", async () => {
    await initializePluginPolicy();
    await pulse("prep");
    await setPluginEnabled("preparation", true, () => {});
    await writeFile(policy, '{"version":1,"enabled":{"preparation":true}}');
    expect(await pluginActionError("preparation")).toMatch(/policy is unavailable/);
    expect((await readPluginSettings()).policyAvailable).toBe(false);
    await expect(initializePluginPolicy()).rejects.toThrow(/invalid or unreadable/);
    vi.stubEnv("HEARALONG_PLUGIN_POLICY_PATH", undefined);
    expect((await readPluginSettings()).managed).toBe(false);
    expect(await pluginActionError("preparation")).toBeNull();
  });

  it("requires a heartbeat from the same policy installation and preserves identity across restarts", async () => {
    await mkdir(join(root, "policy"));
    await writeFile(policy, JSON.stringify({ version: 1, enabled: { preparation: false, arr: true } }));
    await initializePluginPolicy();
    const installed = await readPluginPolicy(policy);
    expect(installed).toMatchObject({
      installationId: expect.stringMatching(/^[0-9a-f]{32}$/),
      enabled: { preparation: false, arr: true },
    });
    await pulse("prep", { installationId: "a".repeat(32) });
    expect((await readPluginSettings()).plugins[0]?.connection).toBe("incompatible");
    await expect(setPluginEnabled("preparation", true, () => {})).rejects.toThrow(/compatible/);
    await pulse("prep", { installationId: null });
    expect((await readPluginSettings()).plugins[0]?.connection).toBe("incompatible");
    await pulse("prep");
    await setPluginEnabled("preparation", true, () => {});
    await initializePluginPolicy();
    expect(await readPluginPolicy(policy)).toEqual({ ...installed, enabled: { preparation: true, arr: true } });
  });
});
