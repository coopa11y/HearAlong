import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ManagedAccount } from "@hearalong/shared";
import { embyConnection } from "../emby-connection.js";
import type { SetupAuth } from "./auth.js";
import { hashAccountPassword } from "./crypto.js";
import { publicAccount } from "./listener-grants.js";
import { identifyManagedAccountChanges, securityAction } from "./security-audit.js";
import { userPassword } from "./user-password.js";

type Body = Record<string, unknown>;

export async function confirmOwner(
  request: FastifyRequest,
  reply: FastifyReply,
  auth: SetupAuth,
  password: unknown,
): Promise<boolean> {
  const result = await auth.reauthenticateOwner(request, password);
  if (result === "authorized") return true;
  if (result === "blocked")
    reply
      .code(429)
      .header("Retry-After", String(auth.reauthRetryAfter("owner")))
      .send({ error: "Too many attempts. Try again shortly." });
  else reply.code(403).send({ error: "Enter the current owner password to manage an administrator." });
  return false;
}

function validManagedChange(body: Body): boolean {
  return (
    Object.keys(body).every(key =>
      ["enabled", "password", "currentOwnerPassword", "currentAdminPassword"].includes(key),
    ) &&
    (body.enabled === undefined || typeof body.enabled === "boolean") &&
    (body.enabled !== undefined || body.password !== undefined)
  );
}

function needsOwnerConfirmation(target: ManagedAccount, body: Body): boolean {
  return target.role === "admin" && (body.password !== undefined || body.enabled === true);
}

export function registerManagedAccountChanges(
  app: FastifyInstance,
  auth: SetupAuth,
  admin: (request: FastifyRequest, reply: FastifyReply) => ManagedAccount | null,
): void {
  app.patch<{ Params: { id: string }; Body: Body }>(
    "/api/admin/accounts/:id",
    { ...securityAction("change-account"), preValidation: async request => identifyManagedAccountChanges(request) },
    async (request, reply) => {
      const actor = admin(request, reply);
      if (!actor) return;
      const target = auth.accounts.account(request.params.id);
      if (!target) return reply.code(404).send({ error: "Account not found." });
      if (target.id === actor.id || (target.role === "admin" && !actor.owner))
        return reply.code(403).send({ error: "You cannot change this account." });
      const body = request.body ?? {};
      if (!validManagedChange(body)) return reply.code(400).send({ error: "Invalid account change." });
      try {
        if (
          needsOwnerConfirmation(target, body) &&
          !(await confirmOwner(request, reply, auth, body.currentOwnerPassword))
        )
          return;
        if (target.role === "listener" && body.password !== undefined && auth.remembered(request)) {
          const confirmation = await auth.reauthenticate(request, actor, body.currentAdminPassword);
          if (confirmation === "blocked")
            return reply
              .code(429)
              .header("Retry-After", String(auth.reauthRetryAfter(actor.id)))
              .send({ error: "Too many attempts. Try again shortly." });
          if (confirmation !== "authorized")
            return reply.code(403).send({
              error:
                "Enter your current administrator password before resetting a listener’s password on this remembered device.",
            });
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
        return publicAccount(
          auth.accounts.forMediaServer(auth.accounts.account(target.id)!, embyConnection().grantSource),
        );
      } catch (error) {
        return reply
          .code(400)
          .send({ error: error instanceof Error ? error.message : "Could not update the account." });
      }
    },
  );
}
