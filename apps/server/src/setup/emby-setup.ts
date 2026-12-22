import {
  mediaProviderName,
  type MediaConnectionResult,
  type MediaLibraryOption,
  type MediaSetupOption,
  type MediaProvider,
} from "@hearalong/shared";
import { embyConnection, providerRequest } from "../emby-connection.js";
import { inspectPlex } from "../plex.js";
import { matchesPlaybackPattern } from "../playback-devices.js";

interface EmbyUserRow {
  Id?: string;
  Name?: string;
  Policy?: { IsDisabled?: boolean };
}

interface EmbySessionRow {
  Id?: string;
  DeviceId?: string;
  DeviceName?: string;
  Client?: string;
}

interface EmbyLibraryRow {
  Name?: string;
  Locations?: string[];
}

function normalizedUrl(value: string): string {
  const url = new URL(value.trim());
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Use an HTTP or HTTPS media server URL without credentials, a query, or a fragment.");
  }
  return url.toString().replace(/\/$/, "");
}

function users(rows: EmbyUserRow[]): MediaSetupOption[] {
  return rows
    .filter(row => row.Id && row.Name && !row.Policy?.IsDisabled)
    .map(row => ({ id: row.Id!, name: row.Name! }));
}

function devices(rows: EmbySessionRow[]): MediaSetupOption[] {
  const values = new Map<string, MediaSetupOption>();
  for (const row of rows) {
    const name = row.DeviceName || row.Client;
    const id = row.DeviceId || row.Id || name;
    if (id && name && (!values.get(id)?.shareable || row.DeviceId)) {
      values.set(id, {
        id,
        name,
        shareable: Boolean(row.DeviceId),
        ...(!matchesPlaybackPattern(row.DeviceName, row.Client) ? { listenerEligible: false } : {}),
      });
    }
  }
  return [...values.values()].toSorted((left, right) => left.name.localeCompare(right.name));
}

function libraries(rows: EmbyLibraryRow[]): MediaLibraryOption[] {
  return rows
    .filter(row => row.Name && Array.isArray(row.Locations))
    .map(row => ({ name: row.Name!, paths: row.Locations!.filter(Boolean) }));
}

export async function inspectEmby(
  value: string,
  apiKey: string,
  provider: MediaProvider = "emby",
): Promise<MediaConnectionResult> {
  const url = normalizedUrl(value);
  if (!apiKey.trim()) throw new Error(`Enter a dedicated ${mediaProviderName(provider)} API key.`);
  const connection = embyConnection(provider, url, apiKey);
  if (provider === "plex") return inspectPlex(connection);
  const [info, userRows, sessionRows, libraryRows] = await Promise.all([
    providerRequest<{ Id?: string; ServerName?: string; ProductName?: string }>(connection, "/System/Info"),
    providerRequest<EmbyUserRow[]>(connection, "/Users"),
    providerRequest<EmbySessionRow[]>(connection, "/Sessions"),
    providerRequest<EmbyLibraryRow[]>(connection, "/Library/VirtualFolders"),
  ]);
  if (provider === "jellyfin" && !info.ProductName?.includes("Jellyfin"))
    throw new Error("This URL did not identify itself as a Jellyfin server.");
  return {
    ...(typeof info.Id === "string" && /^[\w-]{1,128}$/.test(info.Id) ? { serverId: info.Id } : {}),
    serverName: info.ServerName?.trim() || new URL(url).hostname,
    users: users(userRows),
    devices: devices(sessionRows),
    libraries: libraries(libraryRows),
  };
}

export function normalizeEmbyUrl(value: string): string {
  return normalizedUrl(value);
}
