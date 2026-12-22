import { createHash } from "node:crypto";
import { config } from "./config.js";
import { mediaProviderName, type MediaProvider } from "@hearalong/shared";

export class ProviderHttpError extends Error {
  constructor(
    provider: MediaProvider,
    readonly status: number,
  ) {
    super(`${mediaProviderName(provider)} returned HTTP ${status}.`);
  }
}

export class ProviderResponseTooLarge extends Error {
  constructor() {
    super("Media server response exceeds the byte limit.");
  }
}

export interface EmbyConnection {
  provider: MediaProvider;
  url: string;
  apiKey: string;
  profileId: string;
  source: string;
  grantSource: string;
  serverId: string;
  clientIdentifier?: string;
}

export function embyConnection(
  provider = config.mediaProvider,
  url = config.embyUrl,
  apiKey = config.embyApiKey,
  serverId = config.mediaServerId,
): EmbyConnection {
  const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const profileId = config.embyUserId;
  return {
    provider,
    url,
    apiKey,
    serverId,
    profileId,
    source: digest([provider, url, apiKey, serverId, profileId]),
    grantSource: digest([provider, url, serverId]),
  };
}

export function providerItemsPath(
  connection: EmbyConnection,
  userId: string,
  query: URLSearchParams,
  itemId?: string,
): string {
  const path = itemId ? "/Items/" + encodeURIComponent(itemId) : "/Items";
  if (connection.provider === "jellyfin") {
    query.set("userId", userId);
    return path + "?" + query;
  }
  return "/Users/" + encodeURIComponent(userId) + path + "?" + query;
}

export function validateProviderTransport(url: string): "https" | "trusted-http" {
  const address = new URL(url);
  const allowedOrigins = new Set(
    (process.env.HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS ?? "").split(",").map(value => value.trim()),
  );
  if (
    address.username ||
    address.password ||
    address.hash ||
    address.search ||
    (address.protocol !== "https:" && (address.protocol !== "http:" || !allowedOrigins.has(address.origin)))
  ) {
    throw new Error(
      "The media server must use HTTPS unless its exact HTTP origin is listed in HEARALONG_TRUSTED_HTTP_PROVIDER_ORIGINS.",
    );
  }
  return address.protocol === "https:" ? "https" : "trusted-http";
}

export async function providerFetch(
  connection: EmbyConnection,
  pathname: string,
  init?: RequestInit,
): Promise<Response> {
  validateProviderTransport(connection.url);
  const headers = new Headers(init?.headers);
  const jellyfin = connection.provider === "jellyfin";
  if (jellyfin) {
    headers.set(
      "Authorization",
      'MediaBrowser Client="HearAlong", Device="HearAlong Server", DeviceId="hearalong-server", Version="1", Token=' +
        JSON.stringify(connection.apiKey),
    );
  } else if (connection.provider === "plex") {
    headers.set("X-Plex-Token", connection.apiKey);
    headers.set("X-Plex-Product", "HearAlong");
    headers.set(
      "X-Plex-Client-Identifier",
      connection.clientIdentifier ?? "hearalong-" + connection.grantSource.slice(0, 32),
    );
  } else {
    headers.set("X-Emby-Token", connection.apiKey);
  }
  return fetch(connection.url + (connection.provider === "emby" ? "/emby" : "") + pathname, {
    ...init,
    headers,
    redirect: "error",
    signal: init?.signal ?? AbortSignal.timeout(10_000),
  });
}

export async function providerRequest<T>(connection: EmbyConnection, pathname: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("Accept", "application/json");
  if (init?.body) headers.set("Content-Type", "application/json");
  const response = await providerFetch(connection, pathname, { ...init, headers });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    throw new ProviderHttpError(connection.provider, response.status);
  }
  if (response.status === 204) return undefined as T;
  return decodeProviderJson<T>(
    connection.provider,
    (await readProviderBytes(response, 4 * 1024 * 1024)).toString("utf8"),
  );
}

/** Jellyfin 12 can send camel-case DTOs; the provider adapters consume one shape. */
export function decodeProviderJson<T>(provider: MediaProvider, body: string): T {
  if (provider !== "jellyfin") return JSON.parse(body) as T;
  return JSON.parse(body, (_key, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const canonical = Object.entries(value).map(
      ([name, field]) => [name.replace(/^[a-z]/, first => first.toUpperCase()), field] as const,
    );
    if (new Set(canonical.map(([name]) => name)).size !== canonical.length)
      throw new Error("Jellyfin returned ambiguous metadata.");
    return Object.fromEntries(canonical);
  }) as T;
}

export async function readProviderBytes(response: Response, limit: number): Promise<Buffer> {
  const body = response.body;
  if (!body) return Buffer.alloc(0);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > limit) {
    void body.cancel().catch(() => undefined);
    throw new ProviderResponseTooLarge();
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > limit) throw new ProviderResponseTooLarge();
      chunks.push(value);
    }
  } catch (error) {
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
const pendingIdentities = new Map<string, Promise<void>>();
export async function verifyProviderIdentity(connection: EmbyConnection): Promise<void> {
  if (!connection.serverId) throw new Error("Verify and save this media server in Settings first.");
  let pending = pendingIdentities.get(connection.source);
  if (!pending) {
    const identity =
      connection.provider === "plex"
        ? providerRequest<{ MediaContainer?: { machineIdentifier?: string } }>(connection, "/").then(
            info => info.MediaContainer?.machineIdentifier,
          )
        : providerRequest<{ Id?: string }>(connection, "/System/Info").then(info => info.Id);
    pending = identity
      .then(id => {
        if (id !== connection.serverId) throw new Error("The configured media server identity changed.");
      })
      .finally(() => pendingIdentities.delete(connection.source));
    pendingIdentities.set(connection.source, pending);
  }
  await pending;
}
