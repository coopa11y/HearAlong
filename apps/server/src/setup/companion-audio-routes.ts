import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SetupStore } from "./store.js";
import type { SetupService } from "./service.js";
import { audioPreparationRetryOutcome, audioPreparationStatus, hasPreparationIssue, queueAudioPreparationRetry } from "./preparation-status.js";
import { readEndingSettings, saveEndingRule } from "./ending-rules.js";
import { statusForAccount } from "./account-routes.js";
import type { SetupAuth } from "./auth.js";
import { authorizePluginAction } from "./plugin-routes.js";
import { savePreparationPreferences } from "./preparation-preferences.js";

type Body = Record<string, unknown>;
const base = "/api/setup/companion-audio";
const message = (error: unknown) => error instanceof Error ? error.message : "HearAlong could not save companion audio settings.";

export function registerCompanionAudioRoutes(app: FastifyInstance, store: SetupStore, service: SetupService, auth: SetupAuth, {
  authorized, commitGuard,
}: {
  authorized: (request: FastifyRequest, reply: FastifyReply) => boolean;
  commitGuard: (request: FastifyRequest) => () => void;
}): void {
  app.post<{ Body: Body }>(base, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      await service.saveCompanionAudio(request.body ?? {}, commitGuard(request));
      return statusForAccount(service, auth, request);
    } catch (error) {
      return reply.code(400).send({ error: message(error) });
    }
  });

  app.get(`${base}/status`, async (request, reply) => {
    if (!authorized(request, reply)) return;
    return audioPreparationStatus(store);
  });

  app.put<{ Body: Body }>("/api/setup/plugins/preparation/settings", { bodyLimit: 1024 }, async (request, reply) => {
    if (!auth.account(request)?.owner) return reply.code(403).send({ error: "The owner manages plugin settings." });
    if (!await authorizePluginAction("preparation", reply)) return;
    try {
      await savePreparationPreferences(store, request.body ?? {}, commitGuard(request));
      return statusForAccount(service, auth, request);
    } catch (error) { return reply.code(400).send({ error: message(error) }); }
  });

  app.get<{ Params: { revision: string } }>(`${base}/retries/:revision`, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try { return { outcome: await audioPreparationRetryOutcome(request.params.revision) }; }
    catch { return reply.code(400).send({ error: "Invalid audio preparation retry revision." }); }
  });

  app.get(`${base}/endings`, async (request, reply) => {
    if (!authorized(request, reply)) return;
    return readEndingSettings();
  });

  app.put<{ Params: { id: string }; Body: { rule?: unknown } }>(`${base}/endings/:id`, async (request, reply) => {
    if (!authorized(request, reply)) return;
    if (!await authorizePluginAction("preparation", reply)) return;
    try {
      await saveEndingRule(request.params.id, request.body?.rule, commitGuard(request));
      return reply.code(204).send();
    } catch (error) {
      return reply.code(400).send({ error: message(error) });
    }
  });

  app.post<{ Params: { id: string } }>(`${base}/issues/:id/retry`, async (request, reply) => {
    if (!authorized(request, reply)) return;
    if (!await authorizePluginAction("preparation", reply)) return;
    try {
      const guard = commitGuard(request);
      if (!await hasPreparationIssue(request.params.id)) throw new Error("This audio-preparation item is no longer waiting for review.");
      guard();
      const revision = await queueAudioPreparationRetry(request.params.id);
      return reply.code(202).send({ queued: true, revision });
    } catch (error) {
      return reply.code(400).send({ error: message(error) });
    }
  });
}
