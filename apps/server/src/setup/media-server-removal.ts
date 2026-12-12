import { advanceMediaServerRevision } from "../config.js";
import { embyConnection } from "../emby-connection.js";
import { validMediaServerKey } from "../media-server-scope.js";
import type { AccountStore } from "./accounts.js";
import { emptyConfiguration } from "./model.js";
import type { SetupStore } from "./store.js";

export class IncompleteMediaServerRemoval extends Error {
  constructor(cause: unknown) {
    super("Media server cleanup is incomplete. Reconnection is blocked until cleanup succeeds. Reload Settings or restart HearAlong after checking configuration storage.", { cause });
  }
}

export class MediaServerRemovals {
  private completing: Promise<void> | undefined;

  constructor(private readonly store: SetupStore, private readonly accounts: Pick<AccountStore, "revokeMediaServerGrants">,
    private readonly retireCatalog: (id: string) => Promise<void> = async () => {}) {}

  async disconnect(id: string, expectedUrl: unknown, guard: () => void) {
    await this.store.update(({ configuration, secrets }) => {
      const primary = id === "default";
      const server = primary ? configuration.emby : configuration.mediaServers?.find(row => row.id === id);
      if (!server?.url || server.url !== expectedUrl) throw new Error("The media server changed. Reload Settings and try again.");
      if (primary && configuration.mediaServers?.length) throw new Error("Remove the other media servers before removing the default connection.");
      const grantSource = server.serverId ? embyConnection(server.provider ?? "emby", server.url, "", server.serverId).grantSource : undefined;

      // Disconnect and record the cleanup in the same atomic settings write.
      // Saving a matching connection is prohibited until this record is cleared.
      (configuration.pendingMediaServerRemovals ??= []).push({ id, ...(grantSource ? { grantSource } : {}) });
      if (primary) {
        const empty = emptyConfiguration();
        configuration.emby = empty.emby;
        configuration.access = empty.access;
        configuration.mediaPaths = [];
        configuration.setup = { completed: false, currentStep: "emby",
          completedSteps: configuration.setup.completedSteps.filter(step => step === "security" || step === "companion-audio") };
        secrets.embyApiKey = "";
      } else {
        configuration.mediaServers = configuration.mediaServers?.filter(row => row.id !== id) ?? [];
        if (secrets.mediaServerKeys) delete secrets.mediaServerKeys[id];
      }
    }, guard);
    if (id === "default") this.store.applyRuntime();
    else advanceMediaServerRevision(id);
    await this.finishPending();
  }

  finishPending(): Promise<void> {
    return this.completing ??= this.drain().catch((error: unknown) => {
      throw new IncompleteMediaServerRemoval(error);
    }).finally(() => { this.completing = undefined; });
  }

  private async drain() {
    for (;;) {
      const removal = this.store.configuration.pendingMediaServerRemovals?.[0];
      if (!removal) return;
      const { id, grantSource } = removal;
      if ((id !== "default" && !validMediaServerKey(id)) || (grantSource !== undefined && !/^[a-f0-9]{64}$/.test(grantSource))) {
        throw new Error("Invalid pending media server removal.");
      }
      if (grantSource) this.accounts.revokeMediaServerGrants(grantSource);
      await this.retireCatalog(id);
      if (id === "default") await this.store.publishWorkerPolicy(true);
      await this.store.update(({ configuration }) => {
        const remaining = configuration.pendingMediaServerRemovals?.filter(row => row.id !== id);
        if (remaining?.length) configuration.pendingMediaServerRemovals = remaining;
        else delete configuration.pendingMediaServerRemovals;
      });
    }
  }
}
