import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { SetupAuth } from "./auth.js";
import { securityAction, securityRevision } from "./security-audit.js";
import { ArrConnectionConflict, arrConnectionSettings, queueArrConnections } from "./arr-connections.js";
import { cancelArrConnection, sweepArrIntake } from "./arr-intake.js";
import { ArrTestTimeout, testArrConnections } from "./arr-connection-test.js";
import { readInventoryPage, saveInventoryOptions } from "./companion-inventory.js";
import { companionSearchStatus, CompanionSearchUnavailable, requestCompanionSearch } from "./companion-search-requests.js";
import { authorizePluginAction } from "./plugin-routes.js";

export function registerArrSettingsRoutes(app: FastifyInstance, auth: SetupAuth, guard: (request: FastifyRequest) => () => void) {
  const sweep = () => void sweepArrIntake().catch(() => app.log.warn("Could not expire Arr intake."));
  app.addHook("onReady", async () => { await sweepArrIntake().catch(() => app.log.warn("Could not expire Arr intake at startup.")); });
  const timer = setInterval(sweep, 15_000);
  timer.unref();
  app.addHook("onClose", async () => { clearInterval(timer); });
  function authorized(request: FastifyRequest, reply: FastifyReply): boolean {
    if (auth.account(request)?.role === "admin") return true;
    reply.code(403).send({ error: "Administrator access is required." });
    return false;
  }

  app.get<{ Querystring: { mode?: "ongoing" | "backfill"; after?: string } }>("/api/setup/companion-inventory", async (request, reply) => {
    if (!authorized(request, reply)) return;
    try { return await readInventoryPage(request.query.mode ?? "backfill", request.query.after ?? ""); }
    catch { return reply.code(400).send({ error: "HearAlong could not read the companion inventory." }); }
  });
  app.put("/api/setup/companion-inventory", securityAction("change-inventory-options"), async (request, reply) => {
    if (!authorized(request, reply)) return;
    if (!await authorizePluginAction("arr", reply)) return;
    try { return await saveInventoryOptions(request.body, guard(request)); }
    catch { return reply.code(400).send({ error: "HearAlong could not save the companion inventory options." }); }
  });
  app.get("/api/setup/arr-connections", async (request, reply) => {
    if (authorized(request, reply)) return arrConnectionSettings();
  });
  app.post("/api/setup/arr-connections/test", { bodyLimit: 8192, ...securityAction("test-arr-connections") }, async (request, reply) => {
    if (!authorized(request, reply)) return;
    if (!await authorizePluginAction("arr", reply)) return;
    reply.header("Cache-Control", "no-store");
    try { return await testArrConnections(request.body, guard(request)); }
    catch (error) {
      if (error instanceof ArrConnectionConflict) return reply.code(409).send({ error: error.message });
      if (error instanceof ArrTestTimeout) return reply.code(504).send({ error: error.message });
      return reply.code(400).send({ error: "Could not test the Arr pair. Check both URLs, library roots, and API keys." });
    }
  });
  app.get("/api/setup/companion-search", async (request, reply) => {
    if (!authorized(request, reply)) return;
    try { return await companionSearchStatus(); }
    catch { return reply.code(503).send({ error: "Search request status is unavailable." }); }
  });
  app.post("/api/setup/companion-search", { bodyLimit: 1024, ...securityAction("request-companion-search") }, async (request, reply) => {
    if (!authorized(request, reply)) return;
    if (!await authorizePluginAction("arr", reply)) return;
    try {
      await requestCompanionSearch(request.body, guard(request));
      return reply.code(202).send({ queued: true });
    } catch (error) {
      if (error instanceof CompanionSearchUnavailable) return reply.code(409).send({ error: error.message });
      return reply.code(400).send({ error: "Could not request a search. Confirm one eligible missing companion." });
    }
  });
  app.put("/api/setup/arr-connections", { bodyLimit: 8192, ...securityAction("change-arr-connections", "revision") }, async (request, reply) => {
    if (!authorized(request, reply)) return;
    if (!await authorizePluginAction("arr", reply)) return;
    try {
      const revision = await queueArrConnections(request.body, guard(request));
      securityRevision(request, revision);
      return reply.code(202).send({ revision });
    } catch (error) {
      if (error instanceof ArrConnectionConflict) return reply.code(409).send({ error: error.message });
      return reply.code(400).send({ error: "Could not queue Arr connections. Check the URLs, library roots, keys, and settings mount." });
    }
  });
  app.delete<{ Params: { revision: string } }>("/api/setup/arr-connections/:revision", securityAction("cancel-arr-connections", "revision"), async (request, reply) => {
    if (!authorized(request, reply)) return;
    try { await cancelArrConnection(request.params.revision, guard(request)); return reply.code(204).send(); }
    catch (error) {
      if (error instanceof ArrConnectionConflict) return reply.code(409).send({ error: error.message });
      return reply.code(400).send({ error: "Could not cancel the Arr submission." });
    }
  });
}
