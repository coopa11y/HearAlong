import { AsyncLocalStorage } from "node:async_hooks";
import type { FastifyInstance } from "fastify";
import type { StoredMediaServer } from "./setup/model.js";
import type { SetupStore } from "./setup/store.js";

type ScopedServer = StoredMediaServer & { apiKey: string };
const context = new AsyncLocalStorage<{ id: string; read: () => ScopedServer | undefined }>();
export const mediaServerKey = () => context.getStore()?.id;
export const scopedMediaServer = () => context.getStore()?.read();
export const withoutMediaServer = <T>(fn: () => T): T => context.exit(fn);
export const validMediaServerKey = (id: string) => /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);

export function resolveMediaServer(store: SetupStore, id: string): ScopedServer | undefined {
  if (!validMediaServerKey(id)) return undefined;
  const server = store.configuration.mediaServers?.find(row => row.id === id);
  const apiKey = store.secrets.mediaServerKeys?.[id];
  return server && apiKey ? { ...server, apiKey } : undefined;
}

export function withMediaServer<T>(store: SetupStore, id: string, fn: () => T): T {
  return context.run({ id, read: () => resolveMediaServer(store, id) }, fn);
}

export function registerMediaServerScope(app: FastifyInstance, store: SetupStore): void {
  app.addHook("onRequest", (request, reply, done) => {
    if (!request.url.startsWith("/api/") || request.routeOptions.url === "/api/health") return done();
    const raw = (request.query as { server?: unknown } | undefined)?.server;
    if (raw === undefined || raw === "default") return done();
    if (typeof raw !== "string" || !validMediaServerKey(raw) || !resolveMediaServer(store, raw)) {
      void reply.code(404).send({ error: "Media server not found." });
      return;
    }
    withMediaServer(store, raw, done);
  });
}
