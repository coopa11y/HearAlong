import type { FastifyReply, FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import type { ManagedAccount } from "@hearalong/shared";
import { AccountStore, CLAIM_ID, normalizeUsername, OWNER_ID, RESET_ID } from "./accounts.js";
import { hashAccountPassword, needsDigestUpgrade, normalizeSetupCode, verifyAccountPassword, type SecretDigest } from "./crypto.js";
import { failureBudget } from "./auth-throttle.js";
import { MediaBusyError } from "../work-limit.js";
import type { SetupStore } from "./store.js";
import { embyConnection } from "../emby-connection.js";
import { withoutMediaServer, withMediaServer } from "../media-server-scope.js";
import { mediaServerSummaries } from "./media-servers.js";
import { recordVerifiedSignIn } from "./security-audit.js";
import { LoginNamespace } from "./login-namespace.js";
import { hasPlaybackGrant } from "../emby.js";

const day = 86_400_000;
const rememberedLifetime = 30 * day;
const browserLifetime = day;
const claimLifetime = 30 * 60_000;
const resetLifetime = 15 * 60_000;
const cookieName = "hearalong_owner";
const dummyDigest = { salt: "scrypt-v2:" + "0".repeat(32), hash: "0".repeat(128) };

export type LoginResult = "authorized" | "invalid" | "blocked";

function cookieValue(header: string | undefined): string | undefined {
  return header?.split(";").map((value) => value.trim()).find((value) => value.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
}

export class SetupAuth {
  private pendingLogins = 0;
  readonly loginNames: LoginNamespace;

  constructor(private readonly store: SetupStore, readonly accounts: AccountStore) {
    this.loginNames = new LoginNamespace(store, accounts);
  }

  private get claimSessionId(): string { return `${CLAIM_ID}:${this.store.secrets.setupCodeSalt}`; }
  private get ownerSessionId(): string {
    const { ownerSessionSigningKey, ownerPasswordHash } = this.store.secrets;
    return `${OWNER_ID}:${createHash("sha256").update(ownerSessionSigningKey + ":" + ownerPasswordHash).digest("hex")}`;
  }

  owner(): ManagedAccount {
    return {
      id: OWNER_ID, role: "admin", username: this.store.configuration.owner.name, owner: true,
      enabled: Boolean(this.store.secrets.ownerPasswordHash), embyUserId: null, embyDeviceId: null,
    };
  }

  account(request: FastifyRequest): ManagedAccount | null {
    const token = cookieValue(request.headers.cookie);
    const session = token && this.accounts.session(token);
    if (!token || !session || session.accountId === CLAIM_ID || session.accountId.startsWith(`${CLAIM_ID}:`)
      || session.accountId.startsWith(`${RESET_ID}:`)) return null;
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

  availableMediaServers(account: ManagedAccount) {
    const original = this.accounts.account(account.id);
    return original ? mediaServerSummaries(this.store).flatMap(({ id, name, provider, ready }) => {
      if (!ready) return [];
      const granted = () => {
        const connection = embyConnection();
        return hasPlaybackGrant(this.accounts.forMediaServer(original, connection.grantSource), connection);
      };
      const allowed = id === "default" ? withoutMediaServer(granted) : withMediaServer(this.store, id, granted);
      return allowed ? [{ id, name, provider, ready }] : [];
    }) : [];
  }

  isClaim(request: FastifyRequest): boolean {
    const token = cookieValue(request.headers.cookie);
    return this.store.claimAvailable && Boolean(token && this.accounts.session(token)?.accountId === this.claimSessionId);
  }

  async unlock(request: FastifyRequest, reply: FastifyReply, code: string): Promise<boolean> {
    if (!this.store.claimAvailable || code.length > 128 || this.pendingLogins >= 4) return false;
    const budget = failureBudget("setup", request.ip);
    if (this.accounts.throttle.retryAfter([budget])) return false;
    const digest = { salt: this.store.secrets.setupCodeSalt, hash: this.store.secrets.setupCodeHash };
    this.pendingLogins++;
    let accepted: boolean;
    try { accepted = await verifyAccountPassword(normalizeSetupCode(code), digest); }
    catch (error) { if (error instanceof MediaBusyError) return false; throw error; }
    finally { this.pendingLogins--; }
    if (!accepted || !this.store.claimAvailable || this.store.secrets.setupCodeHash !== digest.hash) {
      this.accounts.throttle.failure([budget]);
      return false;
    }
    this.accounts.throttle.clear(budget);
    this.issueSession(request, reply, this.claimSessionId);
    return true;
  }

  async login(request: FastifyRequest, reply: FastifyReply, username: string, password: string, remember = false): Promise<LoginResult> {
    const [source, accountBudget] = this.loginBudgets(request, username);
    const budgets = [source, accountBudget];
    if (this.accounts.throttle.retryAfter(budgets) || this.pendingLogins >= 4) return "blocked";
    if (!username.trim() || username.length > 128 || password.length > 1024) {
      this.accounts.throttle.failure(budgets);
      return "invalid";
    }
    this.pendingLogins++;
    try {
      const candidate = await this.verifiedLogin(username, password);
      if (!candidate || !this.sameLogin(username, candidate.account.id, candidate.digest, candidate.temporaryExpires)) {
        this.accounts.throttle.failure(budgets);
        return "invalid";
      }
      const { account, digest, temporaryExpires } = candidate;
      if (needsDigestUpgrade(digest)) {
        const updated = await this.upgradeVerifiedDigest(account, digest, password);
        if (!updated || !this.sameLogin(username, account.id, updated, temporaryExpires)) return "invalid";
      }
      if (this.accounts.throttle.retryAfter(budgets)) return "blocked";
      this.accounts.throttle.clear(accountBudget);
      if (temporaryExpires !== null) {
        if (temporaryExpires <= Date.now()) return "invalid";
        this.issueResetSession(request, reply, account.id, temporaryExpires);
      } else this.issueSession(request, reply, account.id, remember);
      recordVerifiedSignIn(request, account.id);
      return "authorized";
    } catch (error) {
      if (error instanceof MediaBusyError) return "blocked";
      throw error;
    } finally {
      this.pendingLogins--;
    }
  }

  private loginCandidate(username: string) {
    const owner = this.owner();
    if (normalizeUsername(username) !== normalizeUsername(owner.username)) return this.accounts.credentials(username);
    return !owner.enabled ? null : { account: owner, temporaryExpires: null,
      digest: { salt: this.store.secrets.ownerPasswordSalt, hash: this.store.secrets.ownerPasswordHash } };
  }

  private async verifiedLogin(username: string, password: string) {
    const candidate = this.loginCandidate(username);
    const valid = await verifyAccountPassword(password, candidate?.digest ?? dummyDigest);
    return valid && candidate?.account.enabled ? candidate : null;
  }

  private sameLogin(username: string, id: string, digest: SecretDigest, temporaryExpires: number | null): boolean {
    // A password, account, or owner name can change while hashing.
    const current = this.loginCandidate(username);
    return current?.account.enabled === true && current.account.id === id
      && current.digest.hash === digest.hash && current.digest.salt === digest.salt
      && current.temporaryExpires === temporaryExpires && (temporaryExpires === null || temporaryExpires > Date.now());
  }

  rotateOwnerSessions(): void {
    this.accounts.revokeOwnershipSessions();
  }

  async reauthenticateOwner(request: FastifyRequest, password: unknown): Promise<LoginResult> {
    const account = this.account(request);
    return account?.owner ? this.reauthenticate(request, account, password) : "invalid";
  }

  async reauthenticate(request: FastifyRequest, account: ManagedAccount, password: unknown): Promise<LoginResult> {
    const budget = failureBudget("reauth", account.id);
    if (this.accounts.throttle.retryAfter([budget]) || this.pendingLogins >= 4) return "blocked";
    if (typeof password !== "string" || !password || password.length > 1024 || this.account(request)?.id !== account.id) return "invalid";
    const digest = this.currentDigest(account);
    if (!digest) return "invalid";
    this.pendingLogins++;
    try {
      if (!await verifyAccountPassword(password, digest) || digest.hash !== this.currentDigest(account)?.hash || this.account(request)?.id !== account.id) {
        this.accounts.throttle.failure([budget]);
        return "invalid";
      }
      if (this.accounts.throttle.retryAfter([budget])) return "blocked";
      this.accounts.throttle.clear(budget);
      return "authorized";
    } catch (error) {
      if (error instanceof MediaBusyError) return "blocked";
      throw error;
    } finally { this.pendingLogins--; }
  }

  signInRetryAfter(request: FastifyRequest, username: string): number {
    return this.accounts.throttle.retryAfter([...this.loginBudgets(request, username)]) || 1;
  }

  reauthRetryAfter(accountId: string): number {
    return this.accounts.throttle.retryAfter([failureBudget("reauth", accountId)]) || 1;
  }

  private loginBudgets(request: FastifyRequest, username: string) {
    return [failureBudget("login-source", request.ip, 30), failureBudget("login-account", normalizeUsername(username.slice(0, 128)))] as const;
  }

  private currentDigest(account: ManagedAccount): SecretDigest | undefined {
    return account.owner ? { salt: this.store.secrets.ownerPasswordSalt, hash: this.store.secrets.ownerPasswordHash }
      : this.accounts.credentials(account.username)?.digest;
  }

  private async upgradeVerifiedDigest(account: ManagedAccount, old: SecretDigest, password: string): Promise<SecretDigest | null> {
    const next = await hashAccountPassword(password);
    if (!account.owner) return this.accounts.upgradeDigest(account.id, old, next) ? next : null;
    if (this.store.secrets.ownerPasswordHash !== old.hash || this.store.secrets.ownerPasswordSalt !== old.salt
        || normalizeUsername(this.owner().username) !== normalizeUsername(account.username)) return null;
    await this.store.update(({ secrets }) => {
      if (secrets.ownerPasswordHash === old.hash && secrets.ownerPasswordSalt === old.salt) {
        secrets.ownerPasswordHash = next.hash;
        secrets.ownerPasswordSalt = next.salt;
      }
    });
    return this.store.secrets.ownerPasswordHash === next.hash ? next : null;
  }

  issueSession(request: FastifyRequest, reply: FastifyReply, accountId: string, remember = false): void {
    const claim = accountId.startsWith(`${CLAIM_ID}:`);
    const ttl = claim ? claimLifetime : remember ? rememberedLifetime : browserLifetime;
    this.replaceSession(request, reply, accountId === OWNER_ID ? this.ownerSessionId : accountId, { ttl, remember, persistent: claim || remember });
  }

  private issueResetSession(request: FastifyRequest, reply: FastifyReply, id: string, temporaryExpires: number): void {
    const ttl = Math.min(resetLifetime, temporaryExpires - Date.now());
    this.replaceSession(request, reply, `${RESET_ID}:${id}`, { ttl, remember: false, persistent: false });
  }

  private replaceSession(request: FastifyRequest, reply: FastifyReply, id: string, { ttl, remember, persistent }: {
    ttl: number; remember: boolean; persistent: boolean;
  }) {
    const existing = cookieValue(request.headers.cookie);
    if (existing) this.accounts.revoke(existing);
    this.cookie(request, reply, this.accounts.issueSession(id, Date.now() + ttl, remember), persistent ? ttl : undefined);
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
