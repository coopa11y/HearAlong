import type { FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import type { ManagedAccount } from "@hearalong/shared";
import { type AccountStore, CLAIM_ID, OWNER_ID, RESET_ID } from "./accounts.js";
import type { SetupStore } from "./store.js";
import { embyConnection } from "../emby-connection.js";

const day = 86_400_000;
const rememberedLifetime = 30 * day;
const browserLifetime = day;
const claimLifetime = 30 * 60_000;
const resetLifetime = 15 * 60_000;
const cookieName = "hearalong_owner";

function cookieValue(header: string | undefined): string | undefined {
  return header
    ?.split(";")
    .map(value => value.trim())
    .find(value => value.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
}

export abstract class AuthSessions {
  constructor(
    protected readonly store: SetupStore,
    readonly accounts: AccountStore,
  ) {}

  protected get claimSessionId(): string {
    return `${CLAIM_ID}:${this.store.secrets.setupCodeSalt}`;
  }
  private get ownerSessionId(): string {
    const { ownerSessionSigningKey, ownerPasswordHash } = this.store.secrets;
    return `${OWNER_ID}:${createHash("sha256")
      .update(ownerSessionSigningKey + ":" + ownerPasswordHash)
      .digest("hex")}`;
  }

  owner(): ManagedAccount {
    return {
      id: OWNER_ID,
      role: "admin",
      username: this.store.configuration.owner.name,
      owner: true,
      enabled: Boolean(this.store.secrets.ownerPasswordHash),
      embyUserId: null,
      embyDeviceId: null,
    };
  }

  account(request: FastifyRequest): ManagedAccount | null {
    const token = cookieValue(request.headers.cookie);
    const session = token && this.accounts.session(token);
    if (
      !token ||
      !session ||
      session.accountId === CLAIM_ID ||
      session.accountId.startsWith(`${CLAIM_ID}:`) ||
      session.accountId.startsWith(`${RESET_ID}:`)
    )
      return null;
    const account = session.accountId === this.ownerSessionId ? this.owner() : this.accounts.account(session.accountId);
    if (!account?.enabled) return null;
    return this.accounts.forMediaServer(account, embyConnection().grantSource);
  }

  resetAccount(request: FastifyRequest) {
    const token = cookieValue(request.headers.cookie);
    const session = token && this.accounts.session(token);
    if (!session || !session.accountId.startsWith(`${RESET_ID}:`)) return null;
    const account = this.accounts.account(session.accountId.slice(RESET_ID.length + 1));
    const credentials = account?.enabled ? this.accounts.credentials(account.username) : null;
    return credentials?.temporaryExpires && credentials.temporaryExpires > Date.now() ? credentials : null;
  }

  remembered(request: FastifyRequest): boolean {
    const token = cookieValue(request.headers.cookie);
    return Boolean(token && this.accounts.session(token)?.remembered);
  }

  sessionBinding(request: FastifyRequest): string {
    const token = cookieValue(request.headers.cookie);
    return token ? createHash("sha256").update(token).digest("hex") : "";
  }

  signOutOtherDevices(request: FastifyRequest, id: string): void {
    const token = cookieValue(request.headers.cookie);
    if (token) this.accounts.revokeOtherSessions(id === OWNER_ID ? this.ownerSessionId : id, token);
  }

  isClaim(request: FastifyRequest): boolean {
    const token = cookieValue(request.headers.cookie);
    return (
      this.store.claimAvailable && Boolean(token && this.accounts.session(token)?.accountId === this.claimSessionId)
    );
  }

  rotateOwnerSessions(): void {
    this.accounts.revokeOwnershipSessions();
  }

  issueSession(request: FastifyRequest, reply: FastifyReply, accountId: string, remember = false): void {
    const claim = accountId.startsWith(`${CLAIM_ID}:`);
    const ttl = claim ? claimLifetime : remember ? rememberedLifetime : browserLifetime;
    this.replaceSession(request, reply, accountId === OWNER_ID ? this.ownerSessionId : accountId, {
      ttl,
      remember,
      persistent: claim || remember,
    });
  }

  protected issueResetSession(
    request: FastifyRequest,
    reply: FastifyReply,
    id: string,
    temporaryExpires: number,
  ): void {
    const ttl = Math.min(resetLifetime, temporaryExpires - Date.now());
    this.replaceSession(request, reply, `${RESET_ID}:${id}`, { ttl, remember: false, persistent: false });
  }

  private replaceSession(
    request: FastifyRequest,
    reply: FastifyReply,
    id: string,
    {
      ttl,
      remember,
      persistent,
    }: {
      ttl: number;
      remember: boolean;
      persistent: boolean;
    },
  ) {
    const existing = cookieValue(request.headers.cookie);
    if (existing) this.accounts.revoke(existing);
    this.cookie(
      request,
      reply,
      this.accounts.issueSession(id, Date.now() + ttl, remember),
      persistent ? ttl : undefined,
    );
  }

  logout(request: FastifyRequest, reply: FastifyReply): void {
    const token = cookieValue(request.headers.cookie);
    if (token) this.accounts.revoke(token);
    this.cookie(request, reply, "", 0);
  }

  private cookie(request: FastifyRequest, reply: FastifyReply, token: string, ttl?: number): void {
    const values = [cookieName + "=" + token, "Path=/", "HttpOnly", "SameSite=Strict", "Priority=High"];
    if (ttl !== undefined) values.push("Max-Age=" + Math.floor(ttl / 1000));
    if (request.protocol === "https") values.push("Secure");
    reply.header("Set-Cookie", values.join("; "));
  }
}
