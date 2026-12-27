import type { FastifyInstance, FastifyRequest } from "fastify";
import type { ManagedAccount, SetupStatus, SignedInAccount } from "@hearalong/shared";
import { config } from "../config.js";
import { hasPlaybackGrant, hasProviderGrant } from "../emby.js";
import type { SetupAuth } from "./auth.js";
import type { SetupService } from "./service.js";
import { playbackPreferences } from "./playback-preferences.js";

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

function sameOrigin(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  if (origin) {
    try {
      return new URL(origin).origin === new URL(`${request.protocol}://${request.host}`).origin;
    } catch {
      return false;
    }
  }
  const site = request.headers["sec-fetch-site"];
  return site !== "cross-site" && site !== "same-site";
}

function listenerAllowed(request: FastifyRequest, account: ManagedAccount): boolean {
  const audience = request.routeOptions.config.audience;
  if (audience === "account") return true;
  if (!safeMethods.has(request.method)) return false;
  return (
    audience === "playback-read" ||
    (audience === "profile-read" && Boolean(account.embyUserId) && hasProviderGrant(account))
  );
}

export function registerAccessPolicy(app: FastifyInstance, auth: SetupAuth, ready = () => config.setupComplete): void {
  app.addHook("preHandler", async (request, reply) => {
    const path = request.routeOptions.url;
    if (!path?.startsWith("/api/")) return;
    if (process.env.HEARALONG_REQUIRE_HTTPS === "1" && request.protocol !== "https" && path !== "/api/health") {
      return reply.code(426).send({ error: "Connect to HearAlong through its HTTPS address." });
    }
    if (!safeMethods.has(request.method) && !sameOrigin(request))
      return reply.code(403).send({ error: "Cross-origin request denied." });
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

function signedIn(account: ManagedAccount): SignedInAccount {
  const { id, username, role, owner, embyUserId, embyDeviceId } = account;
  const granted = hasPlaybackGrant(account);
  return {
    id,
    username,
    role,
    owner,
    canBrowse: role === "admin" || Boolean(embyUserId && granted),
    ...(role === "listener" && (!granted || (!embyUserId && !embyDeviceId)) ? { playbackAccess: "none" } : {}),
  };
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
    ...status,
    locked: false,
    account: {
      ...signedIn(account),
      ...(auth.remembered(request) ? { rememberedDevice: true } : {}),
      ...(avatarVersion ? { avatarVersion } : {}),
    },
    ...(mediaServers ? { mediaServers } : {}),
    draft: {
      ...status.draft,
      emby: { ...status.draft.emby, provider: config.mediaProvider },
      playback: playbackPreferences(auth, account),
    },
  };
}
