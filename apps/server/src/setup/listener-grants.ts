import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ManagedAccount } from "@hearalong/shared";
import { hasProviderGrant } from "../emby.js";
import { embyConnection } from "../emby-connection.js";
import type { SetupAuth } from "./auth.js";
import type { SetupService } from "./service.js";
import { securityAction, securityTarget } from "./security-audit.js";
import { PlexLinks } from "./plex-link.js";
import type { ListenerGrant } from "./accounts.js";
import { config } from "../config.js";

type Body = Record<string, unknown>;
const grantField = (value: unknown) => (typeof value === "string" && value.length <= 256 ? value.trim() : "");

export function publicAccount(account: ManagedAccount): ManagedAccount {
  const { grantSource: _grantSource, ...fields } = account;
  return { ...fields, needsRelink: account.role === "listener" && !hasProviderGrant(account) };
}

export async function listenerGrant(service: SetupService, body: Body) {
  const connection = embyConnection();
  const source = connection.grantSource;
  const user = grantField(body.embyUserId);
  const device = grantField(body.embyDeviceId);
  if (connection.provider === "plex" && user)
    throw new Error("Use Plex sign-in to verify a Plex profile, or select a shared playback device.");
  if (Boolean(user) === Boolean(device))
    throw new Error("Choose one media server profile or one shared device for playback access.");
  const options = await service.embyOptions();
  if (!connection.serverId || connection.serverId !== options.serverId)
    throw new Error("Verify and save the current media server in Settings before granting access.");
  if (user && !options.users.some(option => option.id === user))
    throw new Error("Select an available media server profile.");
  if (device && !options.devices.some(option => option.id === device && option.listenerEligible))
    throw new Error("Select an available shared device.");
  if (source !== embyConnection().grantSource) throw new Error("The media server changed. Reload the account form.");
  return { embyUserId: user || null, embyDeviceId: device || null, grantSource: source };
}

function binding(auth: SetupAuth, request: FastifyRequest, target: string) {
  return {
    session: auth.sessionBinding(request),
    target,
    connection: embyConnection(),
    revision: config.runtimeRevision,
  };
}

export function commitPlexGrant<T>(
  links: PlexLinks,
  { auth, request, target }: { auth: SetupAuth; request: FastifyRequest; target: string },
  body: Body,
  save: (grant: ListenerGrant) => T,
): T {
  if (body.embyUserId !== undefined || body.embyDeviceId !== undefined)
    throw new Error("Choose one Plex profile or one shared playback device.");
  const current = binding(auth, request, target);
  return links.commit(current, body.plexLinkChallenge, plex =>
    save({
      embyUserId: plex.userId,
      embyDeviceId: null,
      grantSource: current.connection.grantSource,
      plex,
    }),
  );
}

export function registerListenerGrantRoutes(
  app: FastifyInstance,
  auth: SetupAuth,
  service: SetupService,
  admin: (request: FastifyRequest, reply: FastifyReply) => ManagedAccount | null,
  links: PlexLinks,
): void {
  for (const action of ["start", "check"] as const) {
    app.post<{ Body: Body }>(`/api/admin/plex-profile/${action}`, { bodyLimit: 1024 }, async (request, reply) => {
      if (!admin(request, reply)) return;
      reply.header("Cache-Control", "no-store");
      const body = request.body ?? {};
      const target = body.listenerId === undefined ? "" : grantField(body.listenerId);
      if (body.listenerId !== undefined && (!target || auth.accounts.account(target)?.role !== "listener")) {
        return reply.code(404).send({ error: "Listener not found." });
      }
      const current = binding(auth, request, target);
      try {
        const result = action === "start" ? await links.start(current) : await links.check(current, body.challenge);
        if (!admin(request, reply)) return;
        if (current.revision !== config.runtimeRevision || current.connection.source !== embyConnection().source) {
          return reply.code(409).send({ error: "The media server changed. Start a new Plex link." });
        }
        return result;
      } catch (error) {
        return reply
          .code(400)
          .send({ error: error instanceof Error ? error.message : "Could not verify Plex sign-in." });
      }
    });
  }
  app.put<{ Params: { id: string }; Body: Body }>(
    "/api/admin/accounts/:id/grant",
    securityAction("change-grant", "media-server"),
    async (request, reply) => {
      if (!admin(request, reply)) return;
      const target = auth.accounts.account(request.params.id);
      if (target?.role !== "listener") return reply.code(404).send({ error: "Listener not found." });
      try {
        const body = request.body ?? {};
        const revision = config.runtimeRevision;
        const grant = Object.hasOwn(body, "plexLinkChallenge") ? undefined : await listenerGrant(service, body);
        if (!admin(request, reply)) return;
        const save = (verified: ListenerGrant) => {
          const source = embyConnection().grantSource;
          if (revision !== config.runtimeRevision || verified.grantSource !== source)
            throw new Error("The media server changed. Reload the account form.");
          auth.accounts.linkListener(target.id, verified);
          return source;
        };
        const source = grant ? save(grant) : commitPlexGrant(links, { auth, request, target: target.id }, body, save);
        securityTarget(request, target.id);
        return publicAccount(auth.accounts.forMediaServer(auth.accounts.account(target.id)!, source));
      } catch (error) {
        return reply
          .code(400)
          .send({ error: error instanceof Error ? error.message : "Could not change the listener grant." });
      }
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/admin/accounts/:id/grant",
    securityAction("revoke-grant", "media-server"),
    async (request, reply) => {
      if (!admin(request, reply)) return;
      const target = auth.accounts.account(request.params.id);
      if (target?.role !== "listener") return reply.code(404).send({ error: "Listener not found." });
      const source = embyConnection().grantSource;
      auth.accounts.revokeMediaGrant(target.id, source);
      securityTarget(request, target.id);
      return publicAccount(auth.accounts.forMediaServer(target, source));
    },
  );
}
