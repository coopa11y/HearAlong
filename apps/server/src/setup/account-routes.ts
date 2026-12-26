import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ManagedAccount } from "@hearalong/shared";
import { config } from "../config.js";
import { embyConnection } from "../emby-connection.js";
import { currentStatus } from "../status.js";
import type { SetupAuth } from "./auth.js";
import { hashAccountPassword } from "./crypto.js";
import { SetupService } from "./service.js";
import type { SetupStore } from "./store.js";
import { securityAction, securityTarget } from "./security-audit.js";
import { MediaBusyError, playbackAdmission } from "../work-limit.js";
import { mediaServerIdentity } from "./provider-identity.js";
import { commitPlexGrant, listenerGrant, publicAccount, registerListenerGrantRoutes } from "./listener-grants.js";
import type { ListenerGrant } from "./accounts.js";
import { PlexLinks } from "./plex-link.js";
import { registerAccountSessionRoutes } from "./account-session-routes.js";
import { registerAccountAvatarRoutes } from "./account-avatar-routes.js";
import { userPassword } from "./user-password.js";
import { routeAudience } from "./route-audience.js";
import { confirmOwner, registerManagedAccountChanges } from "./managed-account-changes.js";

export { registerAccessPolicy, statusForAccount } from "./account-access.js";

type Body = Record<string, unknown>;

function text(value: unknown): string {
  return typeof value === "string" && value.length <= 256 ? value.trim() : "";
}

export function registerAccountRoutes(
  app: FastifyInstance,
  store: SetupStore,
  auth: SetupAuth,
  service = new SetupService(store),
): void {
  registerAccountSessionRoutes(app, auth);
  registerAccountAvatarRoutes(app, auth);
  const plexLinks = new PlexLinks();
  app.addHook("onClose", async () => plexLinks.close());
  function admin(request: FastifyRequest, reply: FastifyReply): ManagedAccount | null {
    const account = auth.account(request);
    if (account?.role === "admin") return account;
    reply.code(account ? 403 : 401).send({ error: "Administrator access is required." });
    return null;
  }

  app.get("/api/admin/accounts", async (request, reply) => {
    if (!admin(request, reply)) return;
    const source = embyConnection().grantSource;
    return [auth.owner(), ...auth.accounts.list()].map(account =>
      publicAccount(auth.accounts.forMediaServer(account, source)),
    );
  });

  app.post<{ Body: Body }>(
    "/api/admin/accounts",
    securityAction("create-account", "media-server"),
    async (request, reply) => {
      const actor = admin(request, reply);
      if (!actor) return;
      const body = request.body ?? {};
      const role = body.role;
      if (role !== "admin" && role !== "listener") return reply.code(400).send({ error: "Choose an account role." });
      if (role === "admin" && !actor.owner)
        return reply.code(403).send({ error: "Only the owner can create administrators." });
      const username = text(body.username);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._ -]{1,63}$/.test(username)) {
        return reply
          .code(400)
          .send({ error: "Use 2 to 64 letters, digits, spaces, periods, underscores or hyphens for the username." });
      }
      try {
        if (role === "admin" && !(await confirmOwner(request, reply, auth, body.currentOwnerPassword))) return;
        const password = userPassword(body.password);
        const revision = config.runtimeRevision;
        const needsPlexLink = role === "listener" && Object.hasOwn(body, "plexLinkChallenge");
        const grant =
          role === "listener" && !needsPlexLink
            ? await listenerGrant(service, body)
            : { embyUserId: null, embyDeviceId: null };
        const digest = await hashAccountPassword(password);
        return await auth.loginNames.managed(username, () => {
          const latest = auth.account(request);
          if (
            "grantSource" in grant &&
            (revision !== config.runtimeRevision || grant.grantSource !== embyConnection().grantSource)
          ) {
            return reply.code(409).send({ error: "The media server changed. Reload the account form." });
          }
          if (latest?.role !== "admin" || (role === "admin" && !latest.owner))
            return reply.code(403).send({ error: "Administrator access is required." });
          const save = (verified: ListenerGrant) => auth.accounts.create(username, role, verified, digest);
          const created = needsPlexLink
            ? commitPlexGrant(plexLinks, { auth, request, target: "" }, body, save)
            : save(grant);
          securityTarget(request, created.id);
          return reply.code(201).send(publicAccount(created));
        });
      } catch (error) {
        return reply
          .code(400)
          .send({ error: error instanceof Error ? error.message : "Could not create the account." });
      }
    },
  );

  registerManagedAccountChanges(app, auth, admin);
  registerListenerGrantRoutes(app, auth, service, admin, plexLinks);
  registerPersonalRoutes(app, auth);
}

function registerPersonalRoutes(app: FastifyInstance, auth: SetupAuth) {
  const pendingPasswordChanges = new Set<string>();
  app.get("/api/account/history", routeAudience("account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to continue." });
    return auth.accounts.history.list(account.id);
  });

  app.post<{ Body: Body }>(
    "/api/account/password",
    securityAction("change-password", undefined, "account"),
    async (request, reply) => {
      const account = auth.account(request);
      if (!account || account.owner)
        return reply.code(403).send({ error: "Use owner security settings to change the owner password." });
      if (pendingPasswordChanges.has(account.id) || pendingPasswordChanges.size >= 4)
        return reply.code(429).send({ error: "Another password change is in progress." });
      const current = request.body?.currentPassword;
      if (typeof current !== "string" || current.length > 1024)
        return reply.code(400).send({ error: "Enter your current password." });
      const credentials = auth.accounts.credentials(account.username);
      if (!credentials) return reply.code(401).send({ error: "Sign in to continue." });
      pendingPasswordChanges.add(account.id);
      try {
        const password = userPassword(request.body?.password);
        const verified = await auth.reauthenticate(request, account, current);
        if (verified === "blocked")
          return reply
            .code(429)
            .header("Retry-After", String(auth.reauthRetryAfter(account.id)))
            .send({ error: "Too many attempts. Try again shortly." });
        if (verified !== "authorized") return reply.code(400).send({ error: "The current password is incorrect." });
        const digest = await hashAccountPassword(password);
        if (
          auth.account(request)?.id !== account.id ||
          auth.accounts.credentials(account.username)?.digest.hash !== credentials.digest.hash
        ) {
          return reply.code(401).send({ error: "Sign in to continue." });
        }
        const remember = auth.remembered(request);
        auth.accounts.setPassword(account.id, digest);
        auth.issueSession(request, reply, account.id, remember);
        return reply.code(204).send();
      } catch (error) {
        return reply
          .code(400)
          .send({ error: error instanceof Error ? error.message : "Could not change the password." });
      } finally {
        pendingPasswordChanges.delete(account.id);
      }
    },
  );
  app.delete("/api/account/history", routeAudience("account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to continue." });
    auth.accounts.history.clear(account.id);
    return reply.code(204).send();
  });
  app.post<{ Body: Body }>("/api/account/history", routeAudience("account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to continue." });
    const sessionId = text(request.body?.sessionId);
    const itemId = text(request.body?.itemId);
    if (!sessionId || !itemId) return reply.code(400).send({ error: "A playback session and item are required." });
    const revision = config.runtimeRevision;
    const identity = mediaServerIdentity(embyConnection());
    const generation = auth.accounts.history.generation(account.id);
    const resolved = await playbackAdmission
      .run(account.id, () => currentStatus(sessionId, account))
      .catch(error => {
        if (error instanceof MediaBusyError) return null;
        throw error;
      });
    if (!resolved)
      return reply.code(503).header("Retry-After", "2").send({ error: "HearAlong is busy; try again shortly." });
    const { status } = resolved;
    if (
      revision !== config.runtimeRevision ||
      identity !== mediaServerIdentity(embyConnection()) ||
      status.sessionId !== sessionId ||
      status.nowPlaying?.id !== itemId ||
      !status.companionAudio.available
    ) {
      return reply.code(409).send({ error: "The playback item is no longer available." });
    }
    const current = auth.account(request);
    if (
      current?.id !== account.id ||
      current.role !== account.role ||
      current.grantSource !== account.grantSource ||
      current.embyDeviceId !== account.embyDeviceId ||
      current.embyUserId !== account.embyUserId
    ) {
      return reply.code(401).send({ error: "Sign in to continue." });
    }
    // Old unqualified keys remain untouched: the original server is unknown.
    auth.accounts.history.record(
      account.id,
      {
        itemId: `media:${identity}:${itemId}`,
        title: status.nowPlaying.title,
        subtitle: status.nowPlaying.subtitle,
      },
      generation,
    );
    return reply.code(204).send();
  });
}
