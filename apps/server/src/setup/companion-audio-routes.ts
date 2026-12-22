import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { SetupStore } from "./store.js";
import type { SetupService } from "./service.js";
import {
  audioPreparationRetryOutcome,
  audioPreparationStatus,
  hasPreparationIssue,
  queueAudioPreparationRetry,
} from "./preparation-status.js";
import { readEndingSettings, saveEndingRule } from "./ending-rules.js";
import { validTitleQuery } from "./ending-titles.js";
import { primaryPathsOverride } from "../path-overrides.js";
import { statusForAccount } from "./account-routes.js";
import type { SetupAuth } from "./auth.js";
import { authorizePluginAction } from "./plugin-routes.js";
import { missingManagedWorkerTarget } from "./plugin-policy.js";
import { savePreparationPreferences } from "./preparation-preferences.js";

type Body = Record<string, unknown>;
const base = "/api/setup/companion-audio";
const message = (error: unknown) =>
  error instanceof Error ? error.message : "HearAlong could not save companion audio settings.";

export function registerCompanionAudioRoutes(
  app: FastifyInstance,
  store: SetupStore,
  service: SetupService,
  auth: SetupAuth,
  {
    authorized,
    commitGuard,
    onSourcesChanged,
  }: {
    authorized: (request: FastifyRequest, reply: FastifyReply) => boolean;
    commitGuard: (request: FastifyRequest) => () => void;
    onSourcesChanged: (() => void) | undefined;
  },
): void {
  // Only the owner changes worker policy, including a title-specific exception.
  // Administrators may request another attempt under the existing policy.
  async function authorizePreparation(
    request: FastifyRequest,
    reply: FastifyReply,
    action: "policy" | "ending" | "retry",
  ) {
    const actor = auth.account(request);
    if (actor?.role !== "admin" || (action !== "retry" && !actor.owner)) {
      reply.code(403).send({ error: "Only the owner can change preparation settings." });
      return false;
    }
    if (!(await authorizePluginAction("preparation", reply))) return false;
    if (action !== "ending" && missingManagedWorkerTarget()) {
      reply
        .code(409)
        .send({ error: "Set HEARALONG_WORKER_POLICY_FILE to the shared worker policy path and restart HearAlong." });
      return false;
    }
    if (action === "retry" && store.workerPolicyPending) {
      reply.code(409).send({ error: "Wait for the saved worker policy to sync before retrying preparation." });
      return false;
    }
    return true;
  }

  app.post<{ Body: Body }>(base, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      await service.saveCompanionAudio(request.body ?? {}, commitGuard(request));
      onSourcesChanged?.();
      return statusForAccount(service, auth, request);
    } catch (error) {
      return reply.code(400).send({ error: message(error) });
    }
  });

  app.get<{ Querystring: { offset?: string } }>(`${base}/status`, async (request, reply) => {
    if (!authorized(request, reply)) return;
    const offset = Number(request.query.offset ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset % 25)
      return reply.code(400).send({ error: "Invalid issue page." });
    reply.header("Cache-Control", "no-store");
    return audioPreparationStatus(store, offset);
  });

  app.put<{ Body: Body }>("/api/setup/plugins/preparation/settings", { bodyLimit: 1024 }, async (request, reply) => {
    const guard = commitGuard(request);
    if (!(await authorizePreparation(request, reply, "policy"))) return;
    try {
      await savePreparationPreferences(store, request.body ?? {}, guard);
      onSourcesChanged?.();
      return statusForAccount(service, auth, request);
    } catch (error) {
      return reply.code(400).send({ error: message(error) });
    }
  });

  app.get<{ Params: { revision: string } }>(`${base}/retries/:revision`, async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      return { outcome: await audioPreparationRetryOutcome(request.params.revision) };
    } catch {
      return reply.code(400).send({ error: "Invalid audio preparation retry revision." });
    }
  });

  app.get(`${base}/endings`, async (request, reply) => {
    if (!(await authorizePreparation(request, reply, "ending"))) return;
    reply.header("Cache-Control", "no-store");
    return readEndingSettings();
  });

  // Keep private title filters out of request URLs and proxy access logs.
  app.post(`${base}/endings/search`, { bodyLimit: 1024 }, async (request, reply) => {
    if (!(await authorizePreparation(request, reply, "ending"))) return;
    if (!validTitleQuery(request.body)) return reply.code(400).send({ error: "Invalid ending title search." });
    reply.header("Cache-Control", "no-store");
    return readEndingSettings(request.body);
  });

  app.put<{ Params: { id: string }; Body: { rule?: unknown } }>(`${base}/endings/:id`, async (request, reply) => {
    const guard = commitGuard(request);
    if (!(await authorizePreparation(request, reply, "ending"))) return;
    try {
      const paths = primaryPathsOverride()?.mappings ?? store.configuration.mediaPaths;
      await saveEndingRule(request.params.id, request.body?.rule, guard, [
        ...paths,
        ...(store.configuration.mediaServers ?? []).flatMap(server => server.mediaPaths),
      ]);
      return reply.code(204).send();
    } catch (error) {
      return reply.code(400).send({ error: message(error) });
    }
  });

  app.post<{ Params: { id: string } }>(`${base}/issues/:id/retry`, async (request, reply) => {
    const guard = commitGuard(request);
    if (!(await authorizePreparation(request, reply, "retry"))) return;
    try {
      if (!(await hasPreparationIssue(request.params.id)))
        throw new Error("This audio-preparation item is no longer waiting for review.");
      guard();
      const revision = await queueAudioPreparationRetry(request.params.id, guard);
      return reply.code(202).send({ queued: true, revision });
    } catch (error) {
      return reply.code(400).send({ error: message(error) });
    }
  });
}
