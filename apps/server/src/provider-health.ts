import { config } from "./config.js";
import { verifiedEmbyUser } from "./emby.js";
import { mediaServerKey } from "./media-server-scope.js";

export class ProviderHealth {
  private readonly checks = new Map<string, { revision: number; result: Promise<boolean>; expires: number }>();

  async available(check = verifiedEmbyUser): Promise<boolean> {
    const key = mediaServerKey() ?? "default";
    const revision = config.runtimeRevision;
    let health = this.checks.get(key);
    if (!health || revision !== health.revision || health.expires <= Date.now()) {
      const pending = {
        revision,
        expires: Infinity,
        result: check().then(
          () => true,
          () => false,
        ),
      };
      this.checks.set(key, (health = pending));
      void pending.result.then(() => {
        pending.expires = Date.now() + 5_000;
      });
    }
    return (await health.result) && revision === config.runtimeRevision;
  }
}
