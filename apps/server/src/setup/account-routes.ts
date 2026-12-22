import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ManagedAccount, SetupStatus, SignedInAccount } from "@hearalong/shared";
import { config } from "../config.js";
import { hasPlaybackGrant, hasProviderGrant } from "../emby.js";
import { embyConnection } from "../emby-connection.js";
import { currentStatus } from "../status.js";
import type { SetupAuth } from "./auth.js";
import { hashAccountPassword } from "./crypto.js";
import { SetupService } from "./service.js";
import { playbackPreferences } from "./playback-preferences.js";
import type { SetupStore } from "./store.js";
import { identifyManagedAccountChanges, securityAction, securityTarget } from "./security-audit.js";
import { MediaBusyError, playbackAdmission } from "../work-limit.js";
import { mediaServerIdentity } from "./provider-identity.js";
import { commitPlexGrant, listenerGrant, publicAccount, registerListenerGrantRoutes } from "./listener-grants.js";
import type { ListenerGrant } from "./accounts.js";
import { PlexLinks } from "./plex-link.js";
import { registerAccountSessionRoutes } from "./account-session-routes.js";
import { registerAccountAvatarRoutes } from "./account-avatar-routes.js";
import { userPassword } from "./user-password.js";
import { routeAudience } from "./route-audience.js";

type Body = Record<string, unknown>;
const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

function sameOrigin(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  if (origin) {
    try { return new URL(origin).origin === new URL(`${request.protocol}://${request.host}`).origin; }
    catch { return false; }
  }
  const site = request.headers["sec-fetch-site"];
  return site !== "cross-site" && site !== "same-site";
}

function listenerAllowed(request: FastifyRequest, account: ManagedAccount): boolean {
  const audience = request.routeOptions.config.audience;
  if (audience === "account") return true;
  if (!safeMethods.has(request.method)) return false;
  return audience === "playback-read" || (audience === "profile-read" && Boolean(account.embyUserId) && hasProviderGrant(account));
}

export function registerAccessPolicy(app: FastifyInstance, auth: SetupAuth, ready = () => config.setupComplete): void {
  app.addHook("preHandler", async (request, reply) => {
    const path = request.routeOptions.url;
    if (!path?.startsWith("/api/")) return;
    if (process.env.HEARALONG_REQUIRE_HTTPS === "1" && request.protocol !== "https" && path !== "/api/health") {
      return reply.code(426).send({ error: "Connect to HearAlong through its HTTPS address." });
    }
    if (!safeMethods.has(request.method) && !sameOrigin(request)) return reply.code(403).send({ error: "Cross-origin request denied." });
    const audience = request.routeOptions.config.audience;
    if (audience === "public") return;
    if (audience === "password-reset") {
      if (auth.resetAccount(request)) return;
      return reply.code(401).send({ error: "Sign in with a valid temporary password to continue." });
    }
    if (!ready() && !path.startsWith("/api/setup/")) {
      return reply.code(503).send({ error: "HearAlong setup must be completed first.", setupRequired: true });
    }
    const account = auth.account(request);
    if (account?.role === "admin") return;
    if (account?.role === "listener") {
      if (listenerAllowed(request, account)) return;
      return reply.code(403).send({ error: "This action requires an administrator." });
    }
    if (audience === "claim" && auth.isClaim(request)) return;
    return reply.code(401).send({ error: "Sign in to HearAlong to continue." });
  });
}

async function confirmOwner(request: FastifyRequest, reply: FastifyReply, auth: SetupAuth, password: unknown): Promise<boolean> {
  const result = await auth.reauthenticateOwner(request, password);
  if (result === "authorized") return true;
  if (result === "blocked") reply.code(429).header("Retry-After", String(auth.reauthRetryAfter("owner"))).send({ error: "Too many attempts. Try again shortly." });
  else reply.code(403).send({ error: "Enter the current owner password to manage an administrator." });
  return false;
}

function signedIn(account: ManagedAccount): SignedInAccount {
  const { id, username, role, owner, embyUserId, embyDeviceId } = account;
  const granted = hasPlaybackGrant(account);
  return { id, username, role, owner, canBrowse: role === "admin" || Boolean(embyUserId && granted),
    ...(role === "listener" && (!granted || (!embyUserId && !embyDeviceId)) ? { playbackAccess: "none" } : {}) };
}

export function statusForAccount(service: SetupService, auth: SetupAuth, request: FastifyRequest): SetupStatus {
  const account = auth.account(request);
  if (!account) {
    const status = service.status(!auth.isClaim(request));
    return auth.resetAccount(request) ? { ...status, passwordResetRequired: true } : status;
  }
  const status = service.status(account.role !== "admin");
  const mediaServers = account.role === "admin" ? status.mediaServers : auth.availableMediaServers(account);
  const avatarVersion = auth.accounts.avatars.version(account.id);
  return {
    ...status, locked: false, account: { ...signedIn(account), ...(auth.remembered(request) ? { rememberedDevice: true } : {}), ...(avatarVersion ? { avatarVersion } : {}) },
    ...(mediaServers ? { mediaServers } : {}),
    draft: { ...status.draft, emby: { ...status.draft.emby, provider: config.mediaProvider }, playback: playbackPreferences(auth, account) },
  };
}

function text(value: unknown): string {
  return typeof value === "string" && value.length <= 256 ? value.trim() : "";
}

function validManagedChange(body: Body): boolean {
  return Object.keys(body).every(key => ["enabled", "password", "currentOwnerPassword", "currentAdminPassword"].includes(key))
    && (body.enabled === undefined || typeof body.enabled === "boolean")
    && (body.enabled !== undefined || body.password !== undefined);
}

function needsOwnerConfirmation(target: ManagedAccount, body: Body): boolean {
  return target.role === "admin" && (body.password !== undefined || body.enabled === true);
}

export function registerAccountRoutes(app: FastifyInstance, store: SetupStore, auth: SetupAuth, service = new SetupService(store)): void {
  registerAccountSessionRoutes(app, auth);
  registerAccountAvatarRoutes(app, auth);
  const pendingPasswordChanges = new Set<string>();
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
    return [auth.owner(), ...auth.accounts.list()].map(account => publicAccount(auth.accounts.forMediaServer(account, source)));
  });

  app.post<{ Body: Body }>("/api/admin/accounts", securityAction("create-account", "media-server"), async (request, reply) => {
    const actor = admin(request, reply);
    if (!actor) return;
    const body = request.body ?? {};
    const role = body.role;
    if (role !== "admin" && role !== "listener") return reply.code(400).send({ error: "Choose an account role." });
    if (role === "admin" && !actor.owner) return reply.code(403).send({ error: "Only the owner can create administrators." });
    const username = text(body.username);
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._ -]{1,63}$/.test(username)) {
      return reply.code(400).send({ error: "Use 2 to 64 letters, digits, spaces, periods, underscores or hyphens for the username." });
    }
    try {
      if (role === "admin" && !await confirmOwner(request, reply, auth, body.currentOwnerPassword)) return;
      const password = userPassword(body.password);
      const revision = config.runtimeRevision;
      const needsPlexLink = role === "listener" && Object.hasOwn(body, "plexLinkChallenge");
      const grant = role === "listener" && !needsPlexLink ? await listenerGrant(service, body) : { embyUserId: null, embyDeviceId: null };
      const digest = await hashAccountPassword(password);
      return await auth.loginNames.managed(username, () => {
        const latest = auth.account(request);
        if ("grantSource" in grant && (revision !== config.runtimeRevision || grant.grantSource !== embyConnection().grantSource)) {
          return reply.code(409).send({ error: "The media server changed. Reload the account form." });
        }
        if (latest?.role !== "admin" || (role === "admin" && !latest.owner)) return reply.code(403).send({ error: "Administrator access is required." });
        const save = (verified: ListenerGrant) => auth.accounts.create(username, role, verified, digest);
        const created = needsPlexLink ? commitPlexGrant(plexLinks, { auth, request, target: "" }, body, save) : save(grant);
        securityTarget(request, created.id);
        return reply.code(201).send(publicAccount(created));
      });
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not create the account." });
    }
  });

  app.patch<{ Params: { id: string }; Body: Body }>("/api/admin/accounts/:id", { ...securityAction("change-account"),
    preValidation: async request => identifyManagedAccountChanges(request) }, async (request, reply) => {
    const actor = admin(request, reply);
    if (!actor) return;
    const target = auth.accounts.account(request.params.id);
    if (!target) return reply.code(404).send({ error: "Account not found." });
    if (target.id === actor.id || (target.role === "admin" && !actor.owner)) return reply.code(403).send({ error: "You cannot change this account." });
    const body = request.body ?? {};
    if (!validManagedChange(body)) return reply.code(400).send({ error: "Invalid account change." });
    try {
      if (needsOwnerConfirmation(target, body) && !await confirmOwner(request, reply, auth, body.currentOwnerPassword)) return;
      if (target.role === "listener" && body.password !== undefined && auth.remembered(request)) {
        const confirmation = await auth.reauthenticate(request, actor, body.currentAdminPassword);
        if (confirmation === "blocked") return reply.code(429).header("Retry-After", String(auth.reauthRetryAfter(actor.id))).send({ error: "Too many attempts. Try again shortly." });
        if (confirmation !== "authorized") return reply.code(403).send({ error: "Enter your current administrator password before resetting a listener’s password on this remembered device." });
      }
      const digest = body.password === undefined ? undefined : await hashAccountPassword(userPassword(body.password));
      const latest = auth.account(request);
      if (latest?.id !== actor.id || latest.role !== "admin" || (target.role === "admin" && !latest.owner)) {
        return reply.code(403).send({ error: "Administrator access is required." });
      }
      auth.accounts.changeManagedAccount(target.id, {
        ...(digest ? { digest, temporaryExpires: Date.now() + 24 * 60 * 60_000 } : {}),
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
      });
      return publicAccount(auth.accounts.forMediaServer(auth.accounts.account(target.id)!, embyConnection().grantSource));
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not update the account." });
    }
  });

  registerListenerGrantRoutes(app, auth, service, admin, plexLinks);

  app.get("/api/account/history", routeAudience("account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to continue." });
    return auth.accounts.history(account.id);
  });

  app.post<{ Body: Body }>("/api/account/password", securityAction("change-password", undefined, "account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account || account.owner) return reply.code(403).send({ error: "Use owner security settings to change the owner password." });
    if (pendingPasswordChanges.has(account.id) || pendingPasswordChanges.size >= 4) return reply.code(429).send({ error: "Another password change is in progress." });
    const current = request.body?.currentPassword;
    if (typeof current !== "string" || current.length > 1024) return reply.code(400).send({ error: "Enter your current password." });
    const credentials = auth.accounts.credentials(account.username);
    if (!credentials) return reply.code(401).send({ error: "Sign in to continue." });
    pendingPasswordChanges.add(account.id);
    try {
      const password = userPassword(request.body?.password);
      const verified = await auth.reauthenticate(request, account, current);
      if (verified === "blocked") return reply.code(429).header("Retry-After", String(auth.reauthRetryAfter(account.id))).send({ error: "Too many attempts. Try again shortly." });
      if (verified !== "authorized") return reply.code(400).send({ error: "The current password is incorrect." });
      const digest = await hashAccountPassword(password);
      if (auth.account(request)?.id !== account.id || auth.accounts.credentials(account.username)?.digest.hash !== credentials.digest.hash) {
        return reply.code(401).send({ error: "Sign in to continue." });
      }
      const remember = auth.remembered(request);
      auth.accounts.setPassword(account.id, digest);
      auth.issueSession(request, reply, account.id, remember);
      return reply.code(204).send();
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "Could not change the password." });
    } finally { pendingPasswordChanges.delete(account.id); }
  });
  app.delete("/api/account/history", routeAudience("account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to continue." });
    auth.accounts.clearHistory(account.id);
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
    const resolved = await playbackAdmission.run(account.id, () => currentStatus(sessionId, account)).catch((error) => {
      if (error instanceof MediaBusyError) return null;
      throw error;
    });
    if (!resolved) return reply.code(503).header("Retry-After", "2").send({ error: "HearAlong is busy; try again shortly." });
    const { status } = resolved;
    if (revision !== config.runtimeRevision || identity !== mediaServerIdentity(embyConnection()) || status.sessionId !== sessionId ||
        status.nowPlaying?.id !== itemId || !status.companionAudio.available) {
      return reply.code(409).send({ error: "The playback item is no longer available." });
    }
    const current = auth.account(request);
    if (current?.id !== account.id || current.role !== account.role || current.grantSource !== account.grantSource ||
        current.embyDeviceId !== account.embyDeviceId || current.embyUserId !== account.embyUserId) {
      return reply.code(401).send({ error: "Sign in to continue." });
    }
    // Old unqualified keys remain untouched: the original server is unknown.
    auth.accounts.record(account.id, { itemId: `media:${identity}:${itemId}`, title: status.nowPlaying.title, subtitle: status.nowPlaying.subtitle });
    return reply.code(204).send();
  });
}
