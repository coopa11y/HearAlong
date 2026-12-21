import type { MediaConnectionResult, MediaSetupOption } from "@hearalong/shared";
import { matchesPlaybackPattern } from "./playback-devices.js";
import { providerFetch, providerRequest, type EmbyConnection } from "./emby-connection.js";
import type { EmbyItem, EmbySession, EmbyUser } from "./emby.js";
import { plexCatalogProfile, plexId, plexItem, plexSession, type PlexClient, type PlexMetadata } from "./plex-model.js";

interface Section { key?: string; type?: string; title?: string; Location?: Array<{ path?: string }> }
interface Container {
  machineIdentifier?: string; friendlyName?: string; size?: number; totalSize?: number; offset?: number;
  Directory?: Section[]; Server?: PlexClient[]; Metadata?: PlexMetadata[];
}

async function plexGet(connection: EmbyConnection, path: string, signal?: AbortSignal): Promise<Container> {
  const result = await providerRequest<{ MediaContainer?: Container }>(connection, path, signal ? { signal } : undefined);
  const payload = result?.MediaContainer;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("Plex returned an invalid response.");
  return payload;
}

function validList<T>(rows: unknown, size: number | undefined): T[] {
  if (Array.isArray(rows) && rows.every(row => row && typeof row === "object" && !Array.isArray(row))) return rows as T[];
  if (rows === undefined && size === 0) return [];
  throw new Error("Plex returned an invalid response list.");
}

async function plexSections(connection: EmbyConnection, signal?: AbortSignal) {
  const payload = await plexGet(connection, "/library/sections", signal);
  const sections = validList<Section>(payload.Directory, payload.size);
  if (sections.length > 1000) throw new Error("Plex returned too many library sections.");
  return sections.filter(section => section.type === "movie" || section.type === "show");
}

async function plexPlaybackRows(connection: EmbyConnection) {
  const payload = await plexGet(connection, "/status/sessions");
  return validList<PlexMetadata>(payload.Metadata, payload.size);
}

async function plexClients(connection: EmbyConnection) {
  const payload = await plexGet(connection, "/clients", AbortSignal.timeout(2500)).catch(() => null);
  const clients = new Map<string, PlexClient>();
  for (const row of Array.isArray(payload?.Server) ? payload.Server : []) {
    const id = plexId(row?.machineIdentifier);
    if (id) clients.set(id, row);
  }
  return clients;
}

export async function inspectPlex(connection: EmbyConnection): Promise<MediaConnectionResult> {
  const [info, sections, sessions, clients] = await Promise.all([
    plexGet(connection, "/"), plexSections(connection), plexPlaybackRows(connection), plexClients(connection),
  ]);
  const serverId = plexId(info.machineIdentifier);
  if (!serverId) throw new Error("Plex did not provide a stable server identity.");
  const devices = new Map<string, MediaSetupOption>();
  for (const device of [...clients.values(), ...sessions.flatMap(row => row.Player ? [row.Player] : [])]) {
    const id = plexId(device.machineIdentifier);
    const name = device.title || device.name;
    const client = "product" in device && typeof device.product === "string" ? device.product : undefined;
    if (id) devices.set(id, { id, name: name || "Plex playback device", shareable: true,
      ...(!matchesPlaybackPattern(name, client) ? { listenerEligible: false } : {}) });
  }
  return {
    serverId, serverName: info.friendlyName?.trim() || new URL(connection.url).hostname,
    users: [{ id: plexCatalogProfile, name: "Libraries available to this Plex token" }],
    devices: [...devices.values()],
    libraries: sections.map(section => ({ name: section.title || "Plex library",
      paths: (Array.isArray(section.Location) ? section.Location : []).flatMap(row => typeof row?.path === "string" ? [row.path] : []) })),
  };
}

export async function plexSessions(connection: EmbyConnection): Promise<EmbySession[]> {
  const items = await plexPlaybackRows(connection);
  if (!items.length) return [];
  const clients = await plexClients(connection);
  return items.flatMap(row => { const session = plexSession(row, clients); return session ? [session] : []; });
}

export async function plexLibraryProfile(connection: EmbyConnection, id: string): Promise<EmbyUser> {
  if (id !== plexCatalogProfile) throw new Error("The configured Plex library access is unavailable.");
  await plexSections(connection);
  return { Id: plexCatalogProfile, Name: "Libraries available to this Plex token" };
}

export async function plexItemDetails(connection: EmbyConnection, id: string): Promise<EmbyItem> {
  if (!plexId(id)) throw new Error("Invalid Plex item.");
  const payload = await plexGet(connection, "/library/metadata/" + encodeURIComponent(id));
  const metadata = validList<PlexMetadata>(payload.Metadata, payload.size);
  const item = metadata.length === 1 && metadata[0]?.ratingKey === id ? plexItem(metadata[0]) : undefined;
  if (!item) throw new Error("Plex returned a different item.");
  return item;
}

export async function plexLibraryItems(connection: EmbyConnection): Promise<EmbyItem[]> {
  return [...(await plexLibraryRows(connection, plexItem, item => item.Id)).values()];
}

export async function plexLibraryItemIds(connection: EmbyConnection): Promise<Iterable<string>> {
  return (await plexLibraryRows(connection, row => plexId(row.ratingKey), id => id, "ratingKey")).keys();
}

export async function verifyPlexLibraryAccess(connection: EmbyConnection): Promise<void> {
  await plexSections(connection);
}

async function plexLibraryRows<T>(connection: EmbyConnection, map: (row: PlexMetadata) => T | undefined,
  idFor: (item: T) => string, fields?: string): Promise<Map<string, T>> {
  const budget = AbortSignal.timeout(60_000);
  const sections = await plexSections(connection, budget);
  const items = new Map<string, T>();
  let bytes = 0;
  const size = 200, maxItems = 100_000;
  for (const section of sections) {
    const key = plexId(section.key);
    if (!key) throw new Error("Invalid Plex library section.");
    let total: number | undefined;
    for (let offset = 0; offset <= maxItems; offset += size) {
      const query = new URLSearchParams({ type: section.type === "movie" ? "1" : "4",
        "X-Plex-Container-Start": String(offset), "X-Plex-Container-Size": String(size) });
      if (fields) query.set("includeFields", fields);
      const path = "/library/sections/" + encodeURIComponent(key) + "/all?" + query;
      const page = await plexGet(connection, path, AbortSignal.any([budget, AbortSignal.timeout(10_000)]));
      const metadata = validList<PlexMetadata>(page.Metadata, page.size);
      if (metadata.length > size || offset + metadata.length > maxItems ||
        (page.offset !== undefined && page.offset !== offset) || (offset > 0 && total !== page.totalSize)
        || (page.totalSize !== undefined && (!Number.isSafeInteger(page.totalSize) || page.totalSize > maxItems || page.totalSize < offset + metadata.length))) {
        throw new Error("Plex returned an invalid library page.");
      }
      total = page.totalSize;
      bytes += Buffer.byteLength(JSON.stringify(metadata));
      if (bytes > 96 * 1024 * 1024 || items.size + metadata.length > maxItems) throw new Error("Plex library exceeds its refresh budget.");
      for (const row of metadata) {
        const item = map(row);
        if (!item) throw new Error("Plex returned an invalid library item.");
        const id = idFor(item);
        if (items.has(id)) throw new Error("The Plex library changed during the refresh.");
        items.set(id, item);
      }
      if (total === undefined ? metadata.length < size : offset + metadata.length === total) break;
      if (metadata.length !== size) throw new Error("Plex returned an incomplete library page.");
    }
  }
  return items;
}

let commandId = Date.now();
export async function plexPlaybackCommand(connection: EmbyConnection, deviceId: string | undefined,
  action: "pause" | "play" | "setStreams", audioStream?: string) {
  if (!plexId(deviceId)) throw new Error("This Plex playback device is not available.");
  const query = new URLSearchParams({ type: "video", commandID: String(++commandId) });
  if (action === "setStreams") {
    if (!plexId(audioStream)) throw new Error("This Plex audio track cannot be selected remotely.");
    query.set("audioStreamID", audioStream!);
  }
  // Send commands via the configured PMS only. Never connect to addresses returned by session/client metadata.
  const response = await providerFetch(connection, `/player/playback/${action}?${query}`, {
    headers: { "X-Plex-Target-Client-Identifier": deviceId! },
  });
  await response.body?.cancel().catch(() => undefined);
  if (!response.ok) throw new Error("Plex could not control this playback device through Plex Companion.");
}
