import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { mediaProviderName } from "@hearalong/shared";
import { linkedProfilePolicy } from "./linked-profile.js";
import { embyConnection, providerItemsPath, verifyProviderIdentity, type EmbyConnection } from "./emby-connection.js";
import { plexLibraryItemIds } from "./plex.js";
import { verifyPlexProfileConnection } from "./plex-profile.js";
import { safeEmbyId, scopedGet, visibleProfileItemIds } from "./profile-items.js";
export { safeEmbyId } from "./profile-items.js";

export interface LibraryScope {
  source: string;
  revision: string;
  encodedIds: string;
}

export function libraryScope(source: string, ids: Iterable<string>): LibraryScope {
  const ordered = [...ids].sort();
  // The provider loaders already reject duplicates. SQL only needs the serialized scope.
  const encodedIds = JSON.stringify(ordered);
  return { source, revision: createHash("sha256").update(source).update(encodedIds).digest("hex"), encodedIds };
}

const active = new Map<string, Promise<LibraryScope>>();

async function profilePolicy(connection: EmbyConnection, userId: string, budget: AbortSignal) {
  const profile = await scopedGet<{ Id?: string; Policy?: { IsDisabled?: boolean } } | null>(
    connection,
    "/Users/" + encodeURIComponent(userId),
    budget,
  );
  return linkedProfilePolicy(profile, userId, connection.provider);
}

async function loadScope(connection: EmbyConnection, userId: string): Promise<LibraryScope> {
  if (connection.serverId) await verifyProviderIdentity(connection);
  const budget = AbortSignal.timeout(25_000);
  const policy = await profilePolicy(connection, userId, budget);
  if (!policy) throw new Error(`The linked ${mediaProviderName(connection.provider)} profile is unavailable.`);
  const { ids, pageCount } = await visibleProfileItemIds(connection, userId, budget);
  if (pageCount > 1 && !isDeepStrictEqual(policy, await profilePolicy(connection, userId, budget))) {
    throw new Error("The linked profile's permissions changed while loading.");
  }
  return libraryScope(connection.source, ids);
}

export async function canSeeLibraryArtwork(
  connection: EmbyConnection,
  userId: string,
  itemId: string,
): Promise<boolean> {
  if (connection.provider === "plex") return false;
  if (!safeEmbyId(userId) || !safeEmbyId(itemId) || !connection.serverId) return false;
  await verifyProviderIdentity(connection);
  const budget = AbortSignal.timeout(10_000);
  if (!(await profilePolicy(connection, userId, budget))) return false;
  const query = new URLSearchParams({
    Ids: itemId,
    Recursive: "true",
    Limit: "1",
    EnableImages: "false",
    EnableUserData: "false",
  });
  const result = await scopedGet<{
    Items?: Array<{ Id?: string }>;
  } | null>(connection, providerItemsPath(connection, userId, query), budget);
  return Array.isArray(result?.Items) && result.Items.length === 1 && result.Items[0]?.Id === itemId;
}

// Share concurrent reads, not completed permission decisions. Disabled profiles and
// removed items must not be carried forward from an earlier query or artwork request.
export async function visibleEmbyLibrary(userId: string): Promise<LibraryScope> {
  if (!safeEmbyId(userId)) throw new Error("The linked Emby profile is unavailable.");
  const connection = embyConnection();
  if (connection.provider === "plex") throw new Error("Plex profiles use a separate authorization scope.");
  return concurrentScope(connection.source + ":" + userId, () => loadScope(connection, userId));
}

export async function visiblePlexLibrary(shared: EmbyConnection, scoped: EmbyConnection): Promise<LibraryScope> {
  return concurrentScope(shared.source + ":" + scoped.source, async () => {
    await verifyPlexProfileConnection(scoped);
    const ids = await plexLibraryItemIds(scoped);
    function* namespaced() {
      for (const id of ids) yield "plex:" + id;
    }
    return libraryScope(shared.source, namespaced());
  });
}

function concurrentScope(key: string, load: () => Promise<LibraryScope>): Promise<LibraryScope> {
  let pending = active.get(key);
  if (!pending) {
    if (active.size >= 8) throw new Error("Media server profile checks are busy.");
    pending = load().finally(() => active.delete(key));
    active.set(key, pending);
  }
  return pending;
}
