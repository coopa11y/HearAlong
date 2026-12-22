import type { FastifyInstance } from "fastify";
import type { SetupAuth } from "./auth.js";
import { hashAccountPassword, verifyAccountPassword } from "./crypto.js";
import { securityAction, securityTarget } from "./security-audit.js";
import { userPassword } from "./user-password.js";
import { MediaBusyError } from "../work-limit.js";

type Body = Record<string, unknown>;

export function registerAccountSessionRoutes(app: FastifyInstance, auth: SetupAuth): void {
  const pending = new Set<string>();
  app.post<{ Body: Body }>(
    "/api/account/complete-reset",
    securityAction("complete-password-reset", undefined, "password-reset"),
    async (request, reply) => {
      const reset = auth.resetAccount(request);
      if (!reset) return reply.code(401).send({ error: "Sign in again with a valid temporary password." });
      const id = reset.account.id;
      securityTarget(request, id);
      if (pending.has(id) || pending.size >= 4)
        return reply.code(429).send({ error: "Another password change is in progress." });
      pending.add(id);
      try {
        const password = userPassword(request.body?.password);
        if (await verifyAccountPassword(password, reset.digest)) {
          return reply.code(400).send({ error: "Choose a different password from your temporary one." });
        }
        const digest = await hashAccountPassword(password);
        const latest = auth.resetAccount(request);
        if (latest?.account.id !== id || latest.digest.hash !== reset.digest.hash) {
          return reply.code(401).send({ error: "The temporary password expired or was replaced." });
        }
        auth.accounts.setPassword(id, digest);
        auth.logout(request, reply);
        return reply.code(204).send();
      } catch (error) {
        if (error instanceof MediaBusyError) return reply.code(429).send({ error: "Try again shortly." });
        return reply
          .code(400)
          .send({ error: error instanceof Error ? error.message : "Could not set your personal password." });
      } finally {
        pending.delete(id);
      }
    },
  );

  app.post(
    "/api/account/sign-out-others",
    securityAction("sign-out-other-devices", undefined, "account"),
    async (request, reply) => {
      const account = auth.account(request);
      if (!account) return reply.code(401).send({ error: "Sign in to continue." });
      auth.signOutOtherDevices(request, account.id);
      return reply.code(204).send();
    },
  );
}
