import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { identifyScheduleAction, securityAction, securityRevision } from "./security-audit.js";
import { ScheduleConflict, searchSchedule } from "./search-schedule.js";
import { parseScheduleChange, ScheduleInputError } from "./search-schedule-validation.js";

export function registerSearchScheduleRoutes(
  app: FastifyInstance,
  authorized: (request: FastifyRequest, reply: FastifyReply) => boolean,
  guard: (request: FastifyRequest) => () => void,
) {
  const path = "/api/setup/search-schedule";

  async function handle(request: FastifyRequest, reply: FastifyReply) {
    reply.header("Cache-Control", "no-store");
    if (!authorized(request, reply)) return;
    try {
      if (request.method === "GET" || request.method === "HEAD") return await searchSchedule(guard(request));
      const change = parseScheduleChange(request.body, request.method);
      if ("action" in change) identifyScheduleAction(request, change.action);
      const page = await searchSchedule(guard(request), change);
      securityRevision(request, page.revision);
      return page;
    } catch (error) {
      if (error instanceof ScheduleInputError) return reply.code(400).send({ error: error.message });
      if (error instanceof ScheduleConflict) return reply.code(409).send({ error: error.message });
      return reply
        .code(503)
        .send({ error: "Cannot access the search schedule. Check the Arr controller and refresh." });
    }
  }

  app.get(path, handle);
  app.put(path, { bodyLimit: 2048, ...securityAction("change-search-schedule", "revision") }, handle);
  app.post(path, { bodyLimit: 1024, ...securityAction("control-search-schedule", "revision") }, handle);
}
