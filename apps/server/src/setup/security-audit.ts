import { randomUUID } from "node:crypto";
import type { SearchScheduleAction } from "@hearalong/shared";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { SetupAuth } from "./auth.js";
import { validMediaServerKey } from "../media-server-scope.js";
import { routeAudience } from "./route-audience.js";

export const securityAction = (
  action: string,
  scope?: "media-server" | "revision",
  audience?: Parameters<typeof routeAudience>[0],
) => ({ config: { securityAction: { action, scope }, ...(audience ? { audience } : {}) } });
export type SecurityEvent = {
  actor: string | null;
  target: string | null;
  action: string;
  correlation: string;
  serverId: string | null;
  revision: string | null;
};
type Event = SecurityEvent & { operations?: readonly string[] };
const events = new WeakMap<FastifyRequest, Event>();
const uuid = (value: unknown): value is string => typeof value === "string" && validMediaServerKey(value);

export function securityRevision(request: FastifyRequest, revision: string): void {
  const event = events.get(request);
  if (event && uuid(revision)) event.revision = revision;
}

export function securityTarget(request: FastifyRequest, id: string): void {
  const event = events.get(request);
  if (event) event.target = id;
}

export function identifyScheduleAction(request: FastifyRequest, action: SearchScheduleAction): void {
  const event = events.get(request);
  if (event?.action === "control-search-schedule") event.action = action + "-search-schedule";
}

export function identifyManagedAccountChanges(request: FastifyRequest): void {
  const event = events.get(request);
  if (!event) return;
  const body = request.body as { password?: unknown; enabled?: unknown } | null;
  const operations = [];
  if (body && Object.hasOwn(body, "password")) operations.push("reset-managed-password");
  if (body?.enabled === true) operations.push("enable-managed-account");
  if (body?.enabled === false) operations.push("disable-managed-account");
  if (operations.length) event.operations = operations;
}

export function recordVerifiedSignIn(request: FastifyRequest, id: string): void {
  const event = events.get(request);
  if (event?.action === "sign-in") {
    event.actor = id;
    event.target = id;
  }
}

export function registerSecurityAudit(app: FastifyInstance, auth: SetupAuth): void {
  app.addHook("onRequest", (request, _reply, done) => {
    const metadata = (request.routeOptions.config as { securityAction?: { action: string; scope?: string } })
      .securityAction;
    const action = metadata?.action;
    if (action) {
      const params = request.params as { id?: string; revision?: string } | undefined;
      const server = (request.query as { server?: unknown } | undefined)?.server;
      const account = action === "sign-in" ? null : (auth.account(request)?.id ?? null);
      events.set(request, {
        action,
        actor: account,
        target: uuid(params?.id) ? params.id : null,
        correlation: randomUUID(),
        serverId:
          metadata?.scope === "media-server"
            ? server === undefined || server === "default"
              ? "default"
              : uuid(server)
                ? server
                : null
            : null,
        revision: metadata?.scope === "revision" && uuid(params?.revision) ? params.revision : null,
      });
    }
    done();
  });
  app.addHook("onResponse", (request, reply, done) => {
    const event = events.get(request);
    if (event) {
      try {
        for (const action of event.operations ?? [event.action])
          auth.accounts.audit({ ...event, action }, reply.statusCode);
      } catch {
        request.log.error(
          { auditAction: event.action, correlation: event.correlation },
          "Unable to record a security event",
        );
      }
    }
    done();
  });
}
