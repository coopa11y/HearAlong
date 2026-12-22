import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SetupAuth } from "./auth.js";
import {
  isPluginCapability,
  pluginActionError,
  PluginConfigurationError,
  readPluginSettings,
  setPluginEnabled,
} from "./plugin-policy.js";
import type { PluginCapability } from "@hearalong/shared";
import { securityAction } from "./security-audit.js";
import { initializePluginPolicy } from "./plugin-policy-file.js";

export async function authorizePluginAction(capability: PluginCapability, reply: FastifyReply): Promise<boolean> {
  const error = await pluginActionError(capability);
  if (!error) return true;
  reply.code(409).send({ error });
  return false;
}

export function authorizePluginOwner(auth: SetupAuth, request: FastifyRequest, reply: FastifyReply): boolean {
  if (auth.account(request)?.owner) return true;
  reply.code(403).send({ error: "Only the HearAlong owner can manage plugins." });
  return false;
}

export function pluginOwnerGuard(auth: SetupAuth, request: FastifyRequest, guard?: () => void): () => void {
  return () => {
    if (!auth.account(request)?.owner)
      throw new PluginConfigurationError("Owner access changed. Refresh and sign in again.");
    guard?.();
  };
}

export function registerPluginRoutes(app: FastifyInstance, auth: SetupAuth) {
  app.addHook("onReady", async () => {
    await initializePluginPolicy().catch(() =>
      app.log.warn("Could not initialize the plugin policy; managed plugins will stay disabled."),
    );
  });
  app.get("/api/setup/plugins", async (request, reply) => {
    if (!authorizePluginOwner(auth, request, reply)) return;
    reply.header("Cache-Control", "no-store");
    return readPluginSettings();
  });
  app.put<{ Params: { capability: string }; Body: { enabled?: unknown } }>(
    "/api/setup/plugins/:capability",
    {
      bodyLimit: 1024,
      ...securityAction("change-plugin-policy"),
    },
    async (request, reply) => {
      if (!authorizePluginOwner(auth, request, reply)) return;
      const { capability } = request.params;
      const body = request.body;
      if (!isPluginCapability(capability) || typeof body?.enabled !== "boolean" || Object.keys(body).length !== 1) {
        return reply.code(400).send({ error: "Choose a supported plugin and whether to enable it." });
      }
      try {
        await setPluginEnabled(capability, body.enabled, pluginOwnerGuard(auth, request));
        return readPluginSettings();
      } catch (error) {
        if (error instanceof PluginConfigurationError) return reply.code(409).send({ error: error.message });
        return reply.code(503).send({ error: "Could not save the plugin settings." });
      }
    },
  );
}
