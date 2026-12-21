import { createHash } from "node:crypto";
import type { MediaProvider } from "@hearalong/shared";

// No credentials, profile, connection slot or mutable display name. Older
// environment-only installations may not yet have a verified provider ID.
export function mediaServerIdentity(server: { provider?: MediaProvider; serverId?: string; url: string }): string {
  return createHash("sha256").update(JSON.stringify([
    server.provider ?? "emby", server.serverId ? ["id", server.serverId] : ["url", server.url],
  ])).digest("hex");
}

export function verifiedServerIdentity(reported: string | undefined, previous: string | undefined, suppliedKey: boolean): string {
  if (!reported?.trim()) throw new Error("This media server did not provide a stable server ID.");
  const id = reported.trim();
  if (previous !== id && !suppliedKey) {
    throw new Error("Verify this media server identity again by entering its dedicated API key.");
  }
  return id;
}
