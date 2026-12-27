import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { ActivityNotification, ActivitySection } from "@hearalong/shared";
import type { LibraryCatalogs } from "../library-catalogs.js";
import { withMediaServer, withoutMediaServer } from "../media-server-scope.js";
import type { ProviderHealth } from "../provider-health.js";
import { audioPreparationStatus, heartbeatBudget } from "./preparation-status.js";
import type { SetupAuth } from "./auth.js";
import { mediaServerSummaries } from "./media-servers.js";
import type { AlertAudience } from "./notification-store.js";
import type { SetupStore } from "./store.js";
import { pluginApproved } from "./plugin-policy.js";
import { mediaServerIdentity } from "./provider-identity.js";
import { embyConnection } from "../emby-connection.js";

type Alert = ActivityNotification & { audience: AlertAudience };
type Condition = Omit<ActivityNotification, "id" | "scope">;

class ActivityAlerts {
  private startedAt = Date.now();
  private workerSeen = false;
  private pending?: Promise<Alert[]>;
  constructor(
    private store: SetupStore,
    private auth: SetupAuth,
    private catalogs: LibraryCatalogs,
    private health: ProviderHealth,
  ) {}

  current(): Promise<Alert[]> {
    return (this.pending ??= this.collect().finally(() => {
      delete this.pending;
    }));
  }

  private alert(key: string, condition: Condition): Alert {
    const id = createHash("sha256")
      .update(JSON.stringify([key, condition.occurredAt]))
      .digest("hex");
    return { ...condition, id, scope: "installation", audience: { scope: "installation" } };
  }

  private async serverAlerts(id: string, name: string, key: string): Promise<Alert[]> {
    const revision = this.store.revision;
    const accessible = await this.health.available();
    if (revision !== this.store.revision) return [];
    const since = this.auth.accounts.notifications.since(key, !accessible);
    const { lastFailureAt, scanning } = this.catalogs.current().scanStatus();
    const alerts = [];
    if (since)
      alerts.push(
        this.alert(key, {
          title: "Media server unavailable",
          message: "HearAlong could not verify the connection.",
          occurredAt: since,
          scopeLabel: name,
          serverId: id,
          section: "provider",
        }),
      );
    if (lastFailureAt && !scanning)
      alerts.push(
        this.alert(`refresh:${key}`, {
          title: "Library refresh did not finish",
          message: "Check the connection and retry from Server activity.",
          occurredAt: lastFailureAt,
          scopeLabel: name,
          serverId: id,
          section: "library",
        }),
      );
    return alerts;
  }

  private async workerAlerts(): Promise<Alert[]> {
    const condition = this.auth.accounts.notifications;
    if (!(await pluginApproved("preparation"))) {
      condition.since("worker:heartbeat", false);
      condition.since("worker:review", false);
      return [];
    }
    const status = await audioPreparationStatus(this.store);
    this.workerSeen ||= status.available && Boolean(status.lastCycle);
    const enabled =
      process.env.HEARALONG_WORKER_MONITOR_ENABLED !== "0" &&
      (process.env.HEARALONG_WORKER_MONITOR_ENABLED === "1" || this.workerSeen);
    const target = { scopeLabel: "This installation", serverId: "", section: "preparation" as ActivitySection };
    const offline =
      enabled &&
      Date.now() - this.startedAt >= (this.workerSeen ? 60_000 : heartbeatBudget()) &&
      (!status.available || status.heartbeat === "stale");
    const outage = condition.since("worker:heartbeat", offline);
    const alerts = [];
    if (outage)
      alerts.push(
        this.alert("worker:heartbeat", {
          ...target,
          title: "Preparation worker status unavailable",
          message: "The enabled worker has not reported recently. Check its heartbeat in Server activity.",
          occurredAt: outage,
        }),
      );
    if (status.available && status.reviewRequired > 0) {
      const group =
        status.issueRevision ??
        createHash("sha256")
          .update(
            JSON.stringify([
              status.reviewRequired,
              (status.issues ?? []).map(issue => [issue.id, issue.attempts]).sort(),
            ]),
          )
          .digest("hex");
      const opened = condition.since("worker:review", true)!;
      alerts.push(
        this.alert(`worker:review:${group}`, {
          ...target,
          title: "Companion preparation needs review",
          message: `${status.reviewRequired} ${status.reviewRequired === 1 ? "item needs" : "items need"} attention.`,
          occurredAt: opened,
        }),
      );
    } else if (status.available) condition.since("worker:review", false);
    return alerts;
  }

  private async collect(): Promise<Alert[]> {
    const revision = this.store.revision;
    const configured = mediaServerSummaries(this.store).filter(server => server.ready);
    const keys: string[] = [];
    const check = (id: string, name: string) => {
      const key = `provider:${id}:${mediaServerIdentity(embyConnection())}`;
      keys.push(key);
      return this.serverAlerts(id, name, key);
    };
    const scoped = configured.map(server =>
      server.id === "default"
        ? withoutMediaServer(() => check(server.id, server.name))
        : withMediaServer(this.store, server.id, () => check(server.id, server.name)),
    );
    this.auth.accounts.notifications.retainProviderConditions(keys);
    const [worker, ...servers] = await Promise.all([withoutMediaServer(() => this.workerAlerts()), ...scoped]);
    if (revision !== this.store.revision) return worker;
    return [...worker, ...servers.flat()].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
  }
}

export function registerActivityRoutes(
  app: FastifyInstance,
  store: SetupStore,
  auth: SetupAuth,
  catalogs: LibraryCatalogs,
  health: ProviderHealth,
) {
  const alerts = new ActivityAlerts(store, auth, catalogs, health);
  app.get("/api/activity/notifications", async (request, reply) => {
    const admin = auth.account(request);
    if (admin?.role !== "admin") return reply.code(403).send({ error: "Administrator access is required." });
    const current = await alerts.current();
    const latest = auth.account(request);
    if (latest?.role !== "admin" || latest.id !== admin.id)
      return reply.code(403).send({ error: "Administrator access is required." });
    return current
      .filter(item => !auth.accounts.notifications.hidden(item.id, item.audience, admin.id))
      .map(({ audience: _audience, ...item }) => item);
  });
  app.post<{ Params: { id: string } }>("/api/activity/notifications/:id/acknowledge", async (request, reply) => {
    const admin = auth.account(request);
    if (admin?.role !== "admin") return reply.code(403).send({ error: "Administrator access is required." });
    if (!/^[a-f0-9]{64}$/.test(request.params.id)) return reply.code(404).send();
    const item = (await alerts.current()).find(alert => alert.id === request.params.id);
    const latest = auth.account(request);
    if (latest?.role !== "admin" || latest.id !== admin.id)
      return reply.code(403).send({ error: "Administrator access is required." });
    if (!item || !auth.accounts.notifications.acknowledge(item.id, item.audience, admin.id))
      return reply.code(404).send();
    return reply.code(204).send();
  });
}
