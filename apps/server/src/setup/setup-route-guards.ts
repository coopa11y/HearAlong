import type { FastifyReply, FastifyRequest } from "fastify";
import type { SetupAuth } from "./auth.js";
import type { SetupStore } from "./store.js";

export function setupErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "HearAlong could not save the settings.";
}

export interface SetupGuards {
  authorized: (request: FastifyRequest, reply: FastifyReply) => boolean;
  commitGuard: (request: FastifyRequest) => () => void;
}

export function setupGuards(store: SetupStore, auth: SetupAuth): SetupGuards {
  function authorized(request: FastifyRequest, reply: FastifyReply): boolean {
    if (auth.account(request)?.role !== "admin" && !auth.isClaim(request)) {
      reply.code(401).send({ error: "Unlock owner settings to continue." });
      return false;
    }
    return true;
  }

  function commitGuard(request: FastifyRequest): () => void {
    const actor = auth.account(request);
    const claim = auth.isClaim(request);
    const revision = store.revision;
    return () => {
      const current = auth.account(request);
      if (
        store.revision !== revision ||
        (actor ? current?.id !== actor.id || current.role !== "admin" : !claim || !auth.isClaim(request))
      ) {
        throw new Error("Authorization or server settings changed. Reload Settings and try again.");
      }
    };
  }

  return { authorized, commitGuard };
}
