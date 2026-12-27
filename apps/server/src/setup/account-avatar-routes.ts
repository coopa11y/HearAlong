import type { FastifyInstance } from "fastify";
import type { SetupAuth } from "./auth.js";
import { avatarBodyLimit, cleanAvatar } from "./account-avatar.js";
import { routeAudience } from "./route-audience.js";

export function registerAccountAvatarRoutes(app: FastifyInstance, auth: SetupAuth) {
  const path = "/api/account/avatar";
  const options = routeAudience("account");
  app.get(path, options, async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send();
    const png = auth.accounts.avatars.read(account.id);
    if (!png) return reply.code(404).send();
    return reply
      .type("image/png")
      .header("Cache-Control", "private, no-store")
      .header("X-Content-Type-Options", "nosniff")
      .header("Cross-Origin-Resource-Policy", "same-origin")
      .send(Buffer.from(png));
  });
  app.put<{ Body?: { png?: unknown } }>(path, { ...options, bodyLimit: avatarBodyLimit }, async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send();
    let png: Buffer;
    try {
      png = cleanAvatar(request.body?.png);
    } catch {
      return reply.code(400).send({ error: "Could not read this profile picture. Try another PNG, JPEG, or WebP." });
    }
    return { version: auth.accounts.avatars.save(account.id, png) };
  });
  app.delete(path, options, async (request, reply) => {
    const account = auth.account(request);
    if (!account) return reply.code(401).send();
    auth.accounts.avatars.remove(account.id);
    return reply.code(204).send();
  });
}
