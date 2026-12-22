import { createHash } from "node:crypto";
import type { MediaProvider } from "@hearalong/shared";

type Endpoint = { provider?: MediaProvider; serverId?: string; url: string };

// No credentials, profile, connection slot or mutable display name. Older
// environment-only installations may not yet have a verified provider ID.
export function mediaServerIdentity(server: Endpoint): string {
  return createHash("sha256")
    .update(
      JSON.stringify([server.provider ?? "emby", server.serverId ? ["id", server.serverId] : ["url", server.url]]),
    )
    .digest("hex");
}

export class MediaServerReplacementRequired extends Error {
  constructor(
    readonly confirmation: string,
    current: Endpoint,
    proposed: Endpoint,
  ) {
    super(
      (current.url === proposed.url
        ? `The server identity at ${current.url} has changed.`
        : `The server address changes from ${current.url} to ${proposed.url}.`) +
        " Replacing this connection removes listener access and resets the playback profile, devices and saved folder mappings for this server.",
    );
  }
}

// Bind consent to the exact transition. A key may reach a different server at the same URL.
export function confirmServerReplacement(
  id: string,
  current: Endpoint | undefined,
  proposed: Endpoint,
  revision: number,
  supplied: unknown,
) {
  if (!current?.url) {
    if (supplied !== undefined)
      throw new Error("The connection no longer needs replacement. Reload Settings and try again.");
    return;
  }
  const confirmation = createHash("sha256")
    .update(
      JSON.stringify([
        id,
        revision,
        current.url,
        mediaServerIdentity(current),
        proposed.url,
        mediaServerIdentity(proposed),
      ]),
    )
    .digest("hex");
  if (supplied !== confirmation) throw new MediaServerReplacementRequired(confirmation, current, proposed);
}

export function verifiedServerIdentity(
  reported: string | undefined,
  previous: string | undefined,
  suppliedKey: boolean,
): string {
  if (!reported?.trim()) throw new Error("This media server did not provide a stable server ID.");
  const id = reported.trim();
  if (previous !== id && !suppliedKey) {
    throw new Error("Verify this media server identity again by entering its dedicated API key.");
  }
  return id;
}
