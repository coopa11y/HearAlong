import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { embyConnection } from "./emby-connection.js";
import { withMediaServer } from "./media-server-scope.js";
import { localMediaPath, overlayPathFor } from "./media.js";
import { hashSecret } from "./setup/password-test-support.js";
import { serverFixture, providerFixture, emby, loginPassword } from "./media-server-test-support.js";

describe("media server scope.integration", () => {
  const fixture = serverFixture();

  it("records accepted and rejected Arr cancellations using only the safe revision", async () => {
    const intake = path.join(fixture.root, "intake");
    await mkdir(intake);
    vi.stubEnv("HEARALONG_ARR_SETTINGS_DIR", intake);
    const revision = randomUUID();
    await writeFile(path.join(intake, "pending.json"), JSON.stringify({ revision, credentials: "not-a-real-key" }));
    const request = {
      method: "DELETE" as const,
      url: `/api/setup/arr-connections/${revision}`,
      headers: { cookie: fixture.owner },
    };
    expect((await fixture.app.inject(request)).statusCode).toBe(204);
    expect((await fixture.app.inject(request)).statusCode).toBe(409);
    const audit = fixture.accounts.recentSecurityEvents().slice(0, 2);
    expect(audit).toMatchObject([
      { action: "cancel-arr-connections", revision, status: 409 },
      { action: "cancel-arr-connections", revision, status: 204 },
    ]);
    expect(JSON.stringify(audit)).not.toContain("not-a-real-key");
  });

  it("uses one effective override for admin status, media lookup and worker receipts without masking additional servers", async () => {
    const query = await fixture.addSecond();
    const id = fixture.store.configuration.mediaServers![0]!.id;
    const policy = path.join(fixture.root, "worker-policy.json");
    const stored = { embyPath: "/stored", containerPath: "/stored-local", readable: true };
    const storedAudio = { normalPath: "/stored-local", companionPath: "/stored-audio", readable: true };
    const managed = { embyPath: "/primary", containerPath: "/local", alignedAudioGroup: "Films" };
    const audio = { normalPath: "/local", companionPath: "/audio" };
    const status = async (suffix = "", cookie = fixture.owner) =>
      (await fixture.app.inject({ url: "/api/setup/status" + suffix, headers: { cookie } })).json().draft;
    await fixture.store.update(({ configuration }) => {
      configuration.mediaPaths = [stored];
      configuration.companionAudio.pathMappings = [storedAudio];
    });
    vi.stubEnv("HEARALONG_WORKER_POLICY_FILE", policy);
    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([managed]));
    vi.stubEnv("HEARALONG_COMPANION_PATH_MAPPINGS", JSON.stringify([audio]));
    await fixture.restart();
    await fixture.configureServer(query);
    expect(await status()).toMatchObject({
      mediaPathsOverride: "managed",
      mediaPaths: [managed],
      companionAudio: { pathMappingsOverride: "managed", pathMappings: [audio] },
    });
    expect(await status(query)).not.toHaveProperty("mediaPathsOverride");
    expect((await status(query)).companionAudio.pathMappings).toMatchObject([audio]);
    expect(localMediaPath("/primary/title")).toBe("/local/title");
    expect(overlayPathFor("/local/title")).toBe("/audio/title");
    expect(withMediaServer(fixture.store, id, () => localMediaPath("/fixture/title"))).toBe(fixture.root + "/title");
    expect(JSON.parse(await readFile(policy, "utf8")).arrIntegration.receiptMappings).toEqual([
      { canonicalRoot: "/primary", outputGroup: "Films" },
    ]);
    expect(
      (
        await fixture.app.inject({
          method: "POST",
          url: "/api/setup/media",
          headers: { cookie: fixture.owner },
          payload: { mappings: [stored] },
        })
      ).statusCode,
    ).toBe(400);
    const save = (payload: object) =>
      fixture.app.inject({
        method: "POST",
        url: "/api/setup/companion-audio",
        headers: { cookie: fixture.owner },
        payload,
      });
    expect((await save({ source: "separate-library", pathMappings: [storedAudio] })).statusCode).toBe(400);
    expect((await save({ source: "separate-library" })).statusCode).toBe(200);
    const hidden = await status("", await fixture.signIn("Listener"));
    expect(hidden.mediaPaths).toEqual([]);
    expect(hidden.companionAudio.pathMappings).toEqual([]);
    expect(hidden).not.toHaveProperty("mediaPathsOverride");

    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", JSON.stringify([managed, { embyPath: "/bad" }]));
    vi.stubEnv("HEARALONG_COMPANION_PATH_MAPPINGS", "not-json");
    await fixture.restart();
    expect(await status()).toMatchObject({
      mediaPathsOverride: "invalid",
      mediaPaths: [],
      companionAudio: { pathMappingsOverride: "invalid", pathMappings: [] },
    });
    expect(localMediaPath("/stored/title")).toBeNull();
    expect(overlayPathFor("/stored-local/title")).toBeNull();
    expect(JSON.parse(await readFile(policy, "utf8")).arrIntegration.receiptMappings).toEqual([]);
    expect((await save({ source: "separate-library" })).statusCode).toBe(400);
    expect((await status(query)).mediaPaths).toMatchObject([{ embyPath: "/fixture", containerPath: fixture.root }]);

    vi.stubEnv("HEARALONG_MEDIA_PATH_MAPPINGS", "");
    vi.stubEnv("HEARALONG_COMPANION_PATH_MAPPINGS", "[]");
    await fixture.restart();
    const restored = await status();
    expect(restored.mediaPathsOverride).toBeUndefined();
    expect(restored.companionAudio.pathMappingsOverride).toBeUndefined();
    expect(restored.mediaPaths).toEqual([stored]);
    expect(restored.companionAudio.pathMappings).toEqual([storedAudio]);
    expect(localMediaPath("/stored/title")).toBe("/stored-local/title");
    expect(overlayPathFor("/stored-local/title")).toBe("/stored-audio/title");
  });

  it.each(["options", "test"])(
    "discards provider %s returned after authorization or settings change",
    async operation => {
      const actor = fixture.accounts.create(
        "Fixture admin",
        "admin",
        { embyUserId: null, embyDeviceId: null },
        hashSecret(loginPassword),
      );
      const headers = { cookie: "hearalong_owner=" + fixture.accounts.issueSession(actor.id, Date.now() + 60_000) };
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).endsWith("/Users")) {
          if (operation === "options") fixture.accounts.setEnabled(actor.id, false);
          else
            await fixture.store.update(({ configuration }) => {
              configuration.emby.serverId = "changed";
            });
        }
        return providerFixture(input, init);
      });
      const response =
        operation === "options"
          ? await fixture.app.inject({ url: "/api/setup/media-server/options", headers })
          : await fixture.app.inject({
              method: "POST",
              url: "/api/setup/media-server/test",
              headers,
              payload: { url: emby },
            });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toContain("Authorization or server settings changed");
      expect(response.body).not.toContain("Shared spelling");
    },
  );

  it("reports effective shared-device access per server without deleting a temporarily blocked grant", async () => {
    const query = await fixture.addSecond();
    const row = fixture.store.configuration.mediaServers![0]!;
    const account = fixture.accounts.list()[0]!;
    const first = embyConnection().grantSource;
    const second = embyConnection(row.provider, row.url, "", row.serverId).grantSource;
    for (const grantSource of [first, second]) {
      fixture.accounts.linkListener(account.id, { grantSource, embyDeviceId: "same-device", embyUserId: null });
    }
    await fixture.store.update(({ configuration }) => {
      const extra = configuration.mediaServers![0]!;
      extra.access.userId = "same-profile";
      extra.mediaPaths = [{ embyPath: "/fixture", containerPath: fixture.root, readable: true }];
      configuration.access.allowAllDevices = false;
      configuration.access.deviceSelectionVersion = 1;
      configuration.access.allowedDevices = [];
    });
    fixture.store.applyRuntime();
    const headers = { cookie: await fixture.signIn("Listener") };
    const status = async (scope: string) =>
      (await fixture.app.inject({ url: "/api/setup/status" + scope, headers })).json();
    expect(await status("")).toMatchObject({ mediaServers: [{ id: row.id }], account: { playbackAccess: "none" } });
    const secondary = await status(query);
    expect(secondary.mediaServers).toMatchObject([{ id: row.id }]);
    expect(secondary.account.playbackAccess).toBeUndefined();
    expect(fixture.accounts.forMediaServer(account, first).embyDeviceId).toBe("same-device");
    await fixture.store.update(({ configuration }) => {
      configuration.access.allowedDevices = ["same-device"];
    });
    fixture.store.applyRuntime();
    expect((await status(query)).mediaServers).toMatchObject([{ id: "default" }, { id: row.id }]);
    expect((await status("")).account.playbackAccess).toBeUndefined();
  });
});
