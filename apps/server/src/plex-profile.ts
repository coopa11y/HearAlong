import { randomBytes } from "node:crypto";
import type { ManagedAccount } from "@hearalong/shared";
import type { EmbySession } from "./emby.js";
import { embyConnection, providerFetch, verifyProviderIdentity, type EmbyConnection } from "./emby-connection.js";
import { plexItemDetails } from "./plex.js";

export interface PlexProfile {
  userId: string;
  name: string;
  token: string;
  clientId: string;
}

// Provider credentials must never be properties of a public account DTO.
const credentials = new WeakMap<ManagedAccount, PlexProfile>();
export const associatePlexProfile = (account: ManagedAccount, profile: PlexProfile) =>
  credentials.set(account, profile);
export const plexProfile = (account: ManagedAccount) => credentials.get(account);
const invalidToken = randomBytes(20).toString("hex");
const checks = new Map<string, Promise<void>>();

export function plexProfileConnection(connection: EmbyConnection, profile: PlexProfile): EmbyConnection {
  return {
    ...embyConnection("plex", connection.url, profile.token, connection.serverId),
    clientIdentifier: profile.clientId,
  };
}

export async function verifyPlexProfileConnection(connection: EmbyConnection): Promise<void> {
  let current = checks.get(connection.source);
  if (!current) {
    current = Promise.all([verifyProviderIdentity(connection), ensurePlexRequiresCredentials(connection)])
      .then(() => {})
      .finally(() => checks.delete(connection.source));
    checks.set(connection.source, current);
  }
  await current;
}

async function ensurePlexRequiresCredentials(connection: EmbyConnection) {
  const invalid = embyConnection("plex", connection.url, invalidToken, connection.serverId);
  const response = await providerFetch(invalid, "/library/sections");
  void response.body?.cancel().catch(() => {});
  if (response.status !== 401 && response.status !== 403) {
    throw new Error(
      "Plex did not require credentials. Remove HearAlong's address from Plex's allowed-without-authentication networks before linking a profile.",
    );
  }
}

export async function plexProfileCanSeeItem(
  connection: EmbyConnection,
  id: string,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    await plexItemDetails(connection, id, signal);
    return true;
  } catch {
    return false;
  }
}

/** Limit concurrent permission probes, not the number of sessions a listener can see. */
export async function visiblePlexSessions(scoped: EmbyConnection, sessions: EmbySession[]) {
  const ids = [...new Set(sessions.flatMap(session => session.NowPlayingItem?.Id ?? []))];
  const visible = new Set<string>();
  const batchSize = 4;
  // Bound the entire sweep even when Plex is unavailable. Never publish a partial timeout as a complete list.
  const deadline = AbortSignal.timeout(3500);
  for (let start = 0; start < ids.length; start += batchSize) {
    const batch = ids.slice(start, start + batchSize);
    await Promise.all(
      batch.map(async id => {
        if (await plexProfileCanSeeItem(scoped, id, deadline)) visible.add(id);
      }),
    );
    deadline.throwIfAborted();
  }
  return sessions.filter(session => visible.has(session.NowPlayingItem?.Id ?? ""));
}
