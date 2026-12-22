import Fastify, { LogController } from "fastify";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { config } from "./config.js";
import { registerPlaybackRoutes } from "./playback-routes.js";
import { registerSetupRoutes } from "./setup/routes.js";
import { SetupAuth } from "./setup/auth.js";
import { SetupStore } from "./setup/store.js";
import { SetupService } from "./setup/service.js";
import { LibraryCatalogs } from "./library-catalogs.js";
import { registerMediaServerScope } from "./media-server-scope.js";
import { registerLibraryRoutes } from "./library-routes.js";
import { AccountStore } from "./setup/accounts.js";
import { registerAccessPolicy, registerAccountRoutes } from "./setup/account-routes.js";
import { registerSecurityAudit } from "./setup/security-audit.js";
import { clearAbandonedBrowserAudio } from "./browser-audio-cache.js";
import { acquireConfigLease } from "./setup/config-lease.js";
import { pendingRestore } from "./setup/restore-guard.js";
import { ProviderHealth } from "./provider-health.js";
import { registerActivityRoutes } from "./setup/activity-routes.js";

export async function createApp() {
  if (process.env.NODE_ENV === "production" && !path.isAbsolute(process.env.HEARALONG_DECODER_SOCKET ?? "")) {
    throw new Error("Production playback requires an absolute isolated decoder socket path.");
  }
  const store = new SetupStore();
  await mkdir(store.root, { recursive: true, mode: 0o700 });
  const release = acquireConfigLease(store.root);
  try {
    if (await pendingRestore(store.root))
      throw new Error("Backup restore is pending. Finish the offline restore before starting HearAlong.");
    return await createLeasedApp(store, release);
  } catch (error) {
    release();
    throw error;
  }
}

async function createLeasedApp(setupStore: SetupStore, release: () => void) {
  // Keep the sanitized completion hook below as the only request log.
  const app = Fastify({
    logger: true,
    logController: new LogController({ disableRequestLogging: true }),
    trustProxy: config.trustProxy,
  });
  app.addHook("onResponse", async (request, reply) => {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url ?? "unmatched",
        status: reply.statusCode,
        durationMs: reply.elapsedTime,
      },
      "request completed",
    );
  });
  await setupStore.initialize(app.log);
  const libraryCatalogs = new LibraryCatalogs(setupStore, () => app.log.warn("Media library refresh failed."));
  const accounts = new AccountStore(
    path.join(setupStore.root, "accounts.sqlite"),
    () => setupStore.secrets.plexProfileEncryptionKey,
  );
  const setupAuth = new SetupAuth(setupStore, accounts);
  const setupService = new SetupService(setupStore);

  app.addHook("onSend", async (request, reply, payload) => {
    reply
      .header(
        "Content-Security-Policy",
        "default-src 'self'; base-uri 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; img-src 'self' data:; media-src 'self' blob:; object-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self' blob:",
      )
      .header("Referrer-Policy", "no-referrer")
      .header("X-Content-Type-Options", "nosniff")
      .header("X-Frame-Options", "DENY")
      .header("Permissions-Policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()")
      .header("Cross-Origin-Opener-Policy", "same-origin")
      .header("Cross-Origin-Resource-Policy", "same-origin");
    if (request.protocol === "https") reply.header("Strict-Transport-Security", "max-age=31536000");
    if (request.routeOptions.url?.startsWith("/api/") && !reply.hasHeader("Cache-Control"))
      reply.header("Cache-Control", "no-store");
    return payload;
  });

  registerSecurityAudit(app, setupAuth);
  registerMediaServerScope(app, setupStore);
  registerAccessPolicy(app, setupAuth);
  registerSetupRoutes(
    app,
    setupStore,
    setupAuth,
    {
      onFinished: () => libraryCatalogs.refreshCurrent(),
      onSourcesChanged: () => {
        void libraryCatalogs.refreshDue(true);
      },
      retireCatalog: id => libraryCatalogs.retire(id),
    },
    setupService,
  );
  app.addHook("onReady", async () => {
    await libraryCatalogs.pruneOrphaned().catch(() => app.log.warn("Could not prune an unused media library catalog."));
  });
  registerAccountRoutes(app, setupStore, setupAuth, setupService);

  await clearAbandonedBrowserAudio();

  const providerHealth = new ProviderHealth();
  registerPlaybackRoutes(app, setupAuth, undefined, providerHealth);
  registerActivityRoutes(app, setupStore, setupAuth, libraryCatalogs, providerHealth);
  registerLibraryRoutes(app, () => libraryCatalogs.current(), setupAuth);

  await app.register(fastifyStatic, {
    root: config.webRoot,
    wildcard: false,
    preCompressed: true,
    globIgnore: ["assets/*.br", "assets/*.gz"],
  });

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith("/api/")) {
      return reply.code(404).send({ error: "Not found" });
    }
    if ((request.method !== "GET" && request.method !== "HEAD") || !request.headers.accept?.includes("text/html"))
      return reply.code(404).send();
    return reply.sendFile("index.html", config.webRoot);
  });

  void libraryCatalogs.refreshDue();
  const librarySchedule = setInterval(() => {
    void libraryCatalogs.refreshDue();
    if (setupStore.workerPolicyPending) void setupStore.reconcileWorkerPolicy();
  }, 60_000);
  const cacheSchedule = setInterval(
    () => void clearAbandonedBrowserAudio().catch(() => app.log.warn("Could not reconcile abandoned browser audio")),
    15 * 60_000,
  );
  librarySchedule.unref();
  cacheSchedule.unref();
  app.addHook("onClose", async () => {
    clearInterval(librarySchedule);
    clearInterval(cacheSchedule);
    try {
      accounts.close();
      await libraryCatalogs.shutdown();
      await setupStore.waitForPolicyWrites();
    } finally {
      release();
    }
  });
  return app;
}
