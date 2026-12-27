import { describe, expect, it, vi } from "vitest";
import { setupAction, type SetupStatus } from "@hearalong/shared";
import { plex, plexKey, serverFixture } from "./media-server-test-support.js";

describe("provider readiness", () => {
  const fixture = serverFixture();

  async function status(cookie: string, query = "") {
    const response = await fixture.app.inject({ url: "/api/setup/status" + query, headers: { cookie } });
    expect(response.statusCode).toBe(200);
    return response.json<SetupStatus>();
  }

  it("keeps capabilities and setup actions scoped to administrators and the selected server", async () => {
    const secondary = await fixture.addSecond();
    const id = new URLSearchParams(secondary).get("server")!;
    const listener = await fixture.signIn("Listener");
    for (const cookie of ["", listener]) {
      const limited = await status(cookie, secondary);
      expect(limited).not.toHaveProperty("readiness");
      expect(setupAction(limited, id)).toBeNull();
      expect(limited.draft.emby.url).toBe("");
    }

    const current = await status(fixture.owner);
    expect(current.readiness).toMatchObject({
      serverId: "default",
      provider: "emby",
      nextAction: null,
      capabilities: { credential: "api-key", libraryAccess: "profile" },
    });
    expect(current.draft.emby.apiKeyConfigured).toBe(true);
    expect(current.readiness).not.toHaveProperty("arrIntegration");
    expect(setupAction(current, id)).toBe("access");
    const scoped = await status(fixture.owner, secondary);
    expect(scoped.readiness).toMatchObject({
      serverId: id,
      provider: "jellyfin",
      nextAction: "access",
      capabilities: { listenerProfile: "server-user" },
    });
    await fixture.configureServer(secondary);
    expect((await status(fixture.owner, secondary)).readiness?.nextAction).toBeNull();
  });

  it("reports token-based library access and a linked profile for Plex without exposing credentials", async () => {
    const response = await fixture.app.inject({
      method: "POST",
      url: "/api/setup/media-server",
      headers: { cookie: fixture.owner },
      payload: { add: true, provider: "plex", url: plex, apiKey: plexKey },
    });
    expect(response.statusCode).toBe(200);
    const servers = response.json<{ status: SetupStatus }>().status.mediaServers;
    const id = servers?.find(row => row.provider === "plex")?.id;
    expect(id).toBeTruthy();
    const scoped = await status(fixture.owner, "?server=" + id);
    expect(scoped.readiness).toEqual({
      serverId: id,
      provider: "plex",
      nextAction: "access",
      capabilities: {
        credential: "server-token",
        libraryAccess: "token",
        listenerProfile: "linked-account",
        defaultHttpPort: 32400,
      },
    });
    expect(JSON.stringify(scoped)).not.toContain(plexKey);
  });

  it("uses the effective folder override and requires saving audio sources, not enabling plugins", async () => {
    const setup = fixture.store.configuration.setup;
    setup.completed = false;
    setup.completedSteps = ["security", "emby", "access"];
    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", "");
    expect((await status(fixture.owner)).readiness?.nextAction).toBe("folders");
    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([{ embyPath: "/film", containerPath: "/video" }]));
    expect((await status(fixture.owner)).readiness?.nextAction).toBe("audio-sources");
    setup.completedSteps.push("companion-audio");
    expect((await status(fixture.owner)).readiness?.nextAction).toBe("finish");
  });
});
