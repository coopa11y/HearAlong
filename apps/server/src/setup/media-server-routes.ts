import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SetupAuth } from "./auth.js";
import type { SetupService } from "./service.js";
import type { SetupStore } from "./store.js";
import { statusForAccount } from "./account-routes.js";
import { setupErrorMessage, type SetupGuards } from "./setup-route-guards.js";
import { mediaServerKey, withoutMediaServer } from "../media-server-scope.js";
import { saveAdditionalMediaServer } from "./media-servers.js";
import { MediaServerReplacementRequired } from "./provider-identity.js";
import { IncompleteMediaServerRemoval, MediaServerRemovals } from "./media-server-removal.js";
import { securityAction } from "./security-audit.js";

type Body = Record<string, unknown>;

export function registerMediaServerRoutes(
  app: FastifyInstance,
  store: SetupStore,
  auth: SetupAuth,
  service: SetupService,
  {
    authorized,
    commitGuard,
    retireCatalog,
  }: SetupGuards & { retireCatalog: ((id: string) => Promise<void>) | undefined },
): void {
  const removals = new MediaServerRemovals(store, auth.accounts, retireCatalog);
  app.addHook("onReady", async () => {
    await removals
      .finishPending()
      .catch(() => app.log.error("Media server cleanup remains pending. Reconnection is blocked."));
  });

  function removalError(error: unknown, request: FastifyRequest, reply: FastifyReply) {
    if (error instanceof MediaServerReplacementRequired) {
      return reply.code(409).send({ error: error.message, replacementConfirmation: error.confirmation });
    }
    if (error instanceof IncompleteMediaServerRemoval) {
      request.log.error("Media server cleanup remains pending. Reconnection is blocked.");
      return reply.code(503).send({ error: error.message });
    }
    return reply.code(400).send({ error: setupErrorMessage(error) });
  }

  app.post<{ Body: Body }>("/api/setup/media-server/test", async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      const guard = commitGuard(request);
      const result = await service.testEmby(
        request.body?.url,
        request.body?.apiKey,
        request.body?.provider,
        request.body?.add === true,
      );
      guard();
      return result;
    } catch (error) {
      return reply.code(400).send({ error: setupErrorMessage(error) });
    }
  });

  app.post<{ Body: Body }>(
    "/api/setup/media-server",
    securityAction("change-provider", "media-server"),
    async (request, reply) => {
      if (!authorized(request, reply)) return;
      try {
        await removals.finishPending();
        if (!authorized(request, reply)) return;
        const { url, apiKey, provider, add, replacementConfirmation: confirmation } = request.body ?? {};
        const guard = commitGuard(request);
        const result =
          add === true || mediaServerKey()
            ? await saveAdditionalMediaServer(store, { url, apiKey, provider, add: add === true, confirmation }, guard)
            : await service.emby(url, apiKey, provider, guard, confirmation);
        await removals.finishPending();
        if (!authorized(request, reply)) return;
        return { status: statusForAccount(service, auth, request), connection: result };
      } catch (error) {
        return removalError(error, request, reply);
      }
    },
  );

  app.get("/api/setup/media-server/options", async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      const guard = commitGuard(request);
      const result = await service.embyOptions();
      guard();
      return result;
    } catch (error) {
      return reply.code(400).send({ error: setupErrorMessage(error) });
    }
  });

  app.delete<{ Body: Body }>(
    "/api/setup/media-server",
    { bodyLimit: 4096, ...securityAction("remove-provider", "media-server") },
    async (request, reply) => {
      if (auth.account(request)?.role !== "admin")
        return reply.code(403).send({ error: "Administrator access is required." });
      try {
        const id = mediaServerKey() ?? "default";
        await removals.disconnect(id, request.body?.url, commitGuard(request));
        return withoutMediaServer(() => statusForAccount(service, auth, request));
      } catch (error) {
        return removalError(error, request, reply);
      }
    },
  );
}
