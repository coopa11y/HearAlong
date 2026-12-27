import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { SetupAuth } from "./auth.js";
import { securityAction, securityRevision } from "./security-audit.js";
import { ArrConnectionConflict, arrConnectionSettings, queueArrConnections } from "./arr-connections.js";
import { cancelArrConnection, sweepArrIntake } from "./arr-intake.js";
import { ArrTestTimeout, testArrConnections } from "./arr-connection-test.js";
import { readInventoryPage, saveInventoryOptions } from "./companion-inventory.js";
import { readCompanionSync, saveCompanionSync, syncIssuePage, SyncConflict } from "./companion-sync.js";
import {
  companionSearchStatus,
  CompanionSearchUnavailable,
  requestCompanionSearch,
} from "./companion-search-requests.js";
import { authorizePluginAction, authorizePluginOwner, pluginOwnerGuard } from "./plugin-routes.js";
import { registerSearchScheduleRoutes } from "./search-schedule-routes.js";

export function registerArrSettingsRoutes(
  app: FastifyInstance,
  auth: SetupAuth,
  guard: (request: FastifyRequest) => () => void,
) {
  registerArrIntakeCleanup(app);
  function authorized(request: FastifyRequest, reply: FastifyReply): boolean {
    if (auth.account(request)?.role === "admin") return true;
    reply.code(403).send({ error: "Administrator access is required." });
    return false;
  }

  const ownerGuard = (request: FastifyRequest) => pluginOwnerGuard(auth, request, guard(request));

  registerSearchScheduleRoutes(app, authorized, guard);
  app.get<{ Querystring: { mode?: "ongoing" | "backfill"; after?: string } }>(
    "/api/setup/companion-inventory",
    async (request, reply) => {
      if (!authorized(request, reply)) return;
      try {
        return await readInventoryPage(request.query.mode, request.query.after ?? "");
      } catch {
        return reply.code(400).send({ error: "HearAlong could not read the companion inventory." });
      }
    },
  );
  app.put("/api/setup/companion-inventory", securityAction("change-inventory-options"), async (request, reply) => {
    if (!authorizePluginOwner(auth, request, reply)) return;
    if (!(await authorizePluginAction("arr", reply))) return;
    try {
      return await saveInventoryOptions(request.body, ownerGuard(request));
    } catch {
      return reply.code(400).send({ error: "HearAlong could not save the companion inventory options." });
    }
  });
  registerCompanionSyncRoutes(app, auth, ownerGuard);
  app.get("/api/setup/arr-connections", async (request, reply) => {
    if (!authorizePluginOwner(auth, request, reply)) return;
    reply.header("Cache-Control", "no-store");
    return arrConnectionSettings();
  });
  app.post(
    "/api/setup/arr-connections/test",
    { bodyLimit: 8192, ...securityAction("test-arr-connections") },
    async (request, reply) => {
      if (!authorizePluginOwner(auth, request, reply)) return;
      if (!(await authorizePluginAction("arr", reply))) return;
      reply.header("Cache-Control", "no-store");
      try {
        return await testArrConnections(request.body, ownerGuard(request));
      } catch (error) {
        if (error instanceof ArrConnectionConflict) return reply.code(409).send({ error: error.message });
        if (error instanceof ArrTestTimeout) return reply.code(504).send({ error: error.message });
        return reply
          .code(400)
          .send({ error: "Could not test the Arr pair. Check both URLs, library roots, and API keys." });
      }
    },
  );
  app.get<{ Querystring: { visible?: string } }>("/api/setup/companion-search", async (request, reply) => {
    if (!authorized(request, reply)) return;
    const { visible } = request.query;
    if (visible !== undefined && typeof visible !== "string")
      return reply.code(400).send({ error: "Invalid inventory page." });
    try {
      return await companionSearchStatus(visible ? visible.split(",") : []);
    } catch {
      return reply.code(503).send({ error: "Search request status is unavailable." });
    }
  });
  app.post(
    "/api/setup/companion-search",
    { bodyLimit: 1024, ...securityAction("request-companion-search") },
    async (request, reply) => {
      if (!authorized(request, reply)) return;
      if (!(await authorizePluginAction("arr", reply))) return;
      try {
        await requestCompanionSearch(request.body, guard(request));
        return reply.code(202).send({ queued: true });
      } catch (error) {
        if (error instanceof CompanionSearchUnavailable) return reply.code(409).send({ error: error.message });
        return reply.code(400).send({ error: "Could not request a search. Confirm one eligible missing companion." });
      }
    },
  );
  app.put(
    "/api/setup/arr-connections",
    { bodyLimit: 8192, ...securityAction("change-arr-connections", "revision") },
    async (request, reply) => {
      if (!authorizePluginOwner(auth, request, reply)) return;
      if (!(await authorizePluginAction("arr", reply))) return;
      try {
        const revision = await queueArrConnections(request.body, ownerGuard(request));
        securityRevision(request, revision);
        return reply.code(202).send({ revision });
      } catch (error) {
        if (error instanceof ArrConnectionConflict) return reply.code(409).send({ error: error.message });
        return reply
          .code(400)
          .send({ error: "Could not queue Arr connections. Check the URLs, library roots, keys, and settings mount." });
      }
    },
  );
  app.delete<{ Params: { revision: string } }>(
    "/api/setup/arr-connections/:revision",
    securityAction("cancel-arr-connections", "revision"),
    async (request, reply) => {
      if (!authorizePluginOwner(auth, request, reply)) return;
      try {
        await cancelArrConnection(request.params.revision, ownerGuard(request));
        return reply.code(204).send();
      } catch (error) {
        if (error instanceof ArrConnectionConflict) return reply.code(409).send({ error: error.message });
        return reply.code(400).send({ error: "Could not cancel the Arr submission." });
      }
    },
  );
}

function registerArrIntakeCleanup(app: FastifyInstance): void {
  const sweep = () => void sweepArrIntake().catch(() => app.log.warn("Could not expire Arr intake."));
  app.addHook("onReady", async () => {
    await sweepArrIntake().catch(() => app.log.warn("Could not expire Arr intake at startup."));
  });
  const timer = setInterval(sweep, 15_000);
  timer.unref();
  app.addHook("onClose", async () => {
    clearInterval(timer);
  });
}

function registerCompanionSyncRoutes(
  app: FastifyInstance,
  auth: SetupAuth,
  ownerGuard: (request: FastifyRequest) => () => void,
): void {
  app.get<{ Querystring: { provider: string; revision: string; offset: string } }>(
    "/api/setup/companion-sync/issues",
    async (request, reply) => {
      if (!authorizePluginOwner(auth, request, reply)) return;
      reply.header("Cache-Control", "no-store");
      const { provider, revision, offset } = request.query;
      try {
        return await syncIssuePage(provider, revision, Number(offset));
      } catch {
        return reply.code(409).send({ error: "Sync issues changed or are unavailable. Refresh sync status." });
      }
    },
  );
  app.get("/api/setup/companion-sync", async (request, reply) => {
    if (!authorizePluginOwner(auth, request, reply)) return;
    reply.header("Cache-Control", "no-store");
    try {
      return await readCompanionSync();
    } catch {
      return reply.code(503).send({ error: "Could not read the catalog sync policy." });
    }
  });
  app.put(
    "/api/setup/companion-sync",
    { bodyLimit: 1024, ...securityAction("change-companion-sync", "revision") },
    async (request, reply) => {
      if (!authorizePluginOwner(auth, request, reply)) return;
      reply.header("Cache-Control", "no-store");
      // The policy checks plugin readiness only for activations, never for turning sync off.
      try {
        const saved = await saveCompanionSync(request.body, ownerGuard(request));
        securityRevision(request, saved.revision);
        return saved;
      } catch (error) {
        if (error instanceof SyncConflict) return reply.code(409).send({ error: error.message });
        return reply.code(400).send({ error: "Could not save catalog sync settings." });
      }
    },
  );
}
