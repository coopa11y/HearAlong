import type { FastifyInstance } from "fastify";
import type { SetupAuth } from "./auth.js";
import { SetupService } from "./service.js";
import type { SetupStore } from "./store.js";
import { registerCompanionAudioRoutes } from "./companion-audio-routes.js";
import { OWNER_ID } from "./accounts.js";
import { statusForAccount } from "./account-routes.js";
import { playbackPreferences, savePlaybackPreferences } from "./playback-preferences.js";
import { registerArrSettingsRoutes } from "./arr-settings-routes.js";
import { registerPluginRoutes } from "./plugin-routes.js";
import { setupErrorMessage, setupGuards, type SetupGuards } from "./setup-route-guards.js";
import { registerMediaServerRoutes } from "./media-server-routes.js";
import { securityAction } from "./security-audit.js";
import { routeAudience } from "./route-audience.js";

type Body = Record<string, unknown>;

function registerOwnerRoutes(
  app: FastifyInstance,
  store: SetupStore,
  auth: SetupAuth,
  service: SetupService,
  { authorized, commitGuard }: SetupGuards,
): void {
  let ownerUpdatePending = false;
  app.get("/api/setup/status", routeAudience("public"), async request => statusForAccount(service, auth, request));

  app.post<{ Body: Body }>(
    "/api/setup/unlock",
    securityAction("claim-verification", undefined, "public"),
    async (request, reply) => {
      if (store.secrets.ownerPasswordHash)
        return reply.code(409).send({ error: "Sign in with your username and password." });
      const code = typeof request.body?.code === "string" ? request.body.code : "";
      if (!(await auth.unlock(request, reply, code)))
        return reply.code(401).send({ error: "The setup code is incorrect, expired, or temporarily blocked." });
      return service.status(false);
    },
  );

  app.post<{ Body: Body }>(
    "/api/setup/login",
    securityAction("sign-in", undefined, "public"),
    async (request, reply) => {
      if (!store.secrets.ownerPasswordHash)
        return reply.code(409).send({ error: "Claim owner access with the one-time code first." });
      const password = typeof request.body?.password === "string" ? request.body.password : "";
      const username = typeof request.body?.username === "string" ? request.body.username : "";
      const result = await auth.login(request, reply, username, password, request.body?.remember === true);
      if (result === "blocked")
        return reply
          .code(429)
          .header("Retry-After", String(auth.signInRetryAfter(request, username)))
          .send({ error: "Too many sign-in attempts. Try again shortly." });
      if (result === "invalid") return reply.code(401).send({ error: "The username or password is incorrect." });
      return reply.code(204).send();
    },
  );

  app.post("/api/auth/logout", routeAudience("public"), async (request, reply) => {
    auth.logout(request, reply);
    return reply.code(204).send();
  });

  app.post<{ Body: Body }>(
    "/api/setup/security",
    securityAction("owner-credentials", undefined, "claim"),
    async (request, reply) => {
      if (!authorized(request, reply)) return;
      if (!auth.account(request)?.owner && !auth.isClaim(request))
        return reply.code(403).send({ error: "Only the owner can change owner credentials." });
      if (ownerUpdatePending) return reply.code(429).send({ error: "Another owner update is in progress." });
      ownerUpdatePending = true;
      try {
        const remember = auth.remembered(request);
        const guard = commitGuard(request);
        if (store.secrets.ownerPasswordHash) {
          const verification = await auth.reauthenticateOwner(request, request.body?.currentPassword);
          if (verification === "blocked")
            return reply
              .code(429)
              .header("Retry-After", String(auth.reauthRetryAfter(OWNER_ID)))
              .send({ error: "Too many attempts. Try again shortly." });
          if (verification !== "authorized")
            return reply.code(403).send({ error: "Enter the current owner password to save changes." });
        }
        const name = request.body?.ownerName;
        await auth.loginNames.owner(name, () => service.security(name, request.body?.password, guard));
        auth.rotateOwnerSessions();
        auth.issueSession(request, reply, OWNER_ID, remember);
        const status = service.status(false);
        return {
          ...status,
          draft: { ...status.draft, playback: playbackPreferences(auth, auth.owner()) },
          account: {
            id: OWNER_ID,
            username: auth.owner().username,
            role: "admin",
            owner: true,
            ...(remember ? { rememberedDevice: true } : {}),
          },
        };
      } catch (error) {
        return reply.code(400).send({ error: setupErrorMessage(error) });
      } finally {
        ownerUpdatePending = false;
      }
    },
  );
}

export function registerSetupRoutes(
  app: FastifyInstance,
  store: SetupStore,
  auth: SetupAuth,
  {
    onFinished,
    onSourcesChanged,
    retireCatalog,
  }: {
    onFinished?: () => void;
    onSourcesChanged?: () => void;
    retireCatalog?: (id: string) => Promise<void>;
  } = {},
  service = new SetupService(store),
): void {
  registerPluginRoutes(app, auth);
  const guards = setupGuards(store, auth);
  const { authorized, commitGuard } = guards;
  registerOwnerRoutes(app, store, auth, service, guards);
  registerMediaServerRoutes(app, store, auth, service, { ...guards, retireCatalog });

  app.post<{ Body: Body }>(
    "/api/setup/access",
    securityAction("change-playback-access", "media-server"),
    async (request, reply) => {
      if (!authorized(request, reply)) return;
      try {
        await service.access(request.body ?? {}, commitGuard(request));
        if (store.configuration.setup.completed) onFinished?.();
        return statusForAccount(service, auth, request);
      } catch (error) {
        return reply.code(400).send({ error: setupErrorMessage(error) });
      }
    },
  );

  app.post<{ Body: Body }>(
    "/api/setup/media",
    securityAction("change-media-paths", "media-server"),
    async (request, reply) => {
      if (!authorized(request, reply)) return;
      try {
        const mappings = await service.mediaPaths(request.body?.mappings, commitGuard(request));
        onSourcesChanged?.();
        return { status: statusForAccount(service, auth, request), mappings };
      } catch (error) {
        return reply.code(400).send({ error: setupErrorMessage(error) });
      }
    },
  );

  app.get("/api/preferences/playback", routeAudience("account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to HearAlong to continue." });
    return playbackPreferences(auth, account);
  });

  app.post<{ Body: Body }>("/api/preferences/playback", routeAudience("account"), async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send({ error: "Sign in to HearAlong to continue." });
    try {
      return savePlaybackPreferences(auth, account, request.body ?? {});
    } catch (error) {
      return reply.code(400).send({ error: setupErrorMessage(error) });
    }
  });

  app.post<{ Body: Body }>("/api/setup/library", async (request, reply) => {
    if (!authorized(request, reply)) return;
    const expected = request.headers["if-match"];
    const current = () => `"library-${store.configuration.library.refreshIntervalMinutes}"`;
    const conflict = () =>
      reply.code(409).send({
        code: "settings_changed",
        error:
          "The library schedule changed or this tab is out of date. Reload Settings and check Automatic refresh before saving.",
      });
    if (expected !== current()) return conflict();
    try {
      await service.library(request.body ?? {}, commitGuard(request));
      onSourcesChanged?.();
      return statusForAccount(service, auth, request);
    } catch (error) {
      if (expected !== current()) return conflict();
      return reply.code(400).send({ code: "invalid_schedule", error: setupErrorMessage(error) });
    }
  });

  registerArrSettingsRoutes(app, auth, commitGuard);

  registerCompanionAudioRoutes(app, store, service, auth, { authorized, commitGuard, onSourcesChanged });

  app.post("/api/setup/finish", async (request, reply) => {
    if (!authorized(request, reply)) return;
    try {
      await service.finish(commitGuard(request));
      onFinished?.();
      return statusForAccount(service, auth, request);
    } catch (error) {
      return reply.code(400).send({ error: setupErrorMessage(error) });
    }
  });
}
