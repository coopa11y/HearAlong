import { randomUUID } from "node:crypto";
import { advanceMediaServerRevision } from "../config.js";
import { mediaProviderName, isMediaProvider, type MediaProvider, type MediaServerSummary } from "@hearalong/shared";
import { embyConnection } from "../emby-connection.js";
import { mediaServerKey, scopedMediaServer } from "../media-server-scope.js";
import { inspectEmby, normalizeEmbyUrl } from "./emby-setup.js";
import type { StoredConfiguration } from "./model.js";
import type { SetupStore } from "./store.js";
import { confirmServerReplacement, verifiedServerIdentity } from "./provider-identity.js";
import { primaryPathsOverride } from "../path-overrides.js";
import { queueMediaServerRemoval } from "./media-server-removal.js";

const maxAdditionalServers = 3;
const emptyAccess = (): StoredConfiguration["access"] => ({
  userId: "",
  userName: "",
  allowAllDevices: true,
  allowedDevices: [],
});

export function mediaServerSummaries(store: SetupStore): MediaServerSummary[] {
  const primary = store.configuration.emby;
  return [
    ...(primary.url && store.secrets.embyApiKey
      ? [
          {
            id: "default",
            name: primary.serverName || mediaProviderName(primary.provider),
            provider: primary.provider ?? "emby",
            url: primary.url,
            ready: store.configuration.setup.completed,
            ...(!store.configuration.access.userId
              ? { nextStep: "access" as const }
              : !(primaryPathsOverride()?.mappings ?? store.configuration.mediaPaths).length
                ? { nextStep: "media" as const }
                : {}),
          } satisfies MediaServerSummary,
        ]
      : []),
    ...(store.configuration.mediaServers ?? []).map(({ id, serverName, provider, url, access, mediaPaths }) => ({
      id,
      name: serverName,
      provider,
      url,
      ready: Boolean(access.userId && mediaPaths.length && store.secrets.mediaServerKeys?.[id]),
      ...(!access.userId ? { nextStep: "access" as const } : !mediaPaths.length ? { nextStep: "media" as const } : {}),
    })),
  ];
}

function rejectDuplicate(
  configuration: StoredConfiguration,
  id: string,
  provider: MediaProvider,
  url: string,
  serverId?: string,
) {
  const source = serverId && embyConnection(provider, url, "", serverId).grantSource;
  if (
    configuration.pendingMediaServerRemovals?.some(
      removal => removal.id === id || (source && removal.grantSource === source),
    )
  ) {
    throw new Error("Finish removing the disconnected media server before reconnecting it.");
  }
  const primary = { ...configuration.emby, id: "default", provider: configuration.emby.provider ?? "emby" };
  if (
    [primary, ...(configuration.mediaServers ?? [])].some(
      row =>
        row.id !== id &&
        (row.url === url || Boolean(serverId && row.provider === provider && row.serverId === serverId)),
    )
  ) {
    throw new Error("That media server is already connected.");
  }
}

function additionalServerTarget(configuration: StoredConfiguration, add: boolean) {
  if (!add) {
    const existing = scopedMediaServer();
    if (!existing) throw new Error("Media server not found.");
    return existing;
  }
  if (!configuration.setup.completed && !configuration.mediaServers?.length) {
    throw new Error("Finish setting up your first media server before adding another.");
  }
  if ((configuration.mediaServers?.length ?? 0) >= maxAdditionalServers)
    throw new Error("HearAlong supports up to four media servers.");
  return undefined;
}

export async function saveAdditionalMediaServer(
  store: SetupStore,
  input: { url: unknown; apiKey: unknown; provider: unknown; add: boolean; confirmation?: unknown },
  guard: () => void,
) {
  const { url, apiKey, provider, add } = input;
  const existing = additionalServerTarget(store.configuration, add);
  if (!isMediaProvider(provider)) throw new Error("Choose Emby, Jellyfin, or Plex.");
  if (typeof url !== "string" || url.length > 2048) throw new Error("Enter a valid media server URL.");
  const address = normalizeEmbyUrl(url);
  const sameEndpoint = existing?.provider === provider && existing.url === address;
  const supplied = typeof apiKey === "string" && apiKey.length <= 4096 ? apiKey.trim() : "";
  const key = supplied || (sameEndpoint ? existing.apiKey : "");
  if (!key) throw new Error("Enter a dedicated API key for this media server.");
  const id = existing?.id ?? randomUUID();
  rejectDuplicate(store.configuration, id, provider, address);
  const connection = await inspectEmby(address, key, provider);
  const serverId = verifiedServerIdentity(connection.serverId, existing?.serverId, Boolean(supplied));
  const sameServer = sameEndpoint && existing.serverId === serverId;
  guard();
  rejectDuplicate(store.configuration, id, provider, address, serverId);
  confirmServerReplacement(
    id,
    sameServer ? undefined : existing,
    { provider, serverId, url: address },
    store.revision,
    input.confirmation,
  );
  await store.update(({ configuration, secrets }) => {
    rejectDuplicate(configuration, id, provider, address, serverId);
    const rows = configuration.mediaServers ?? [];
    if (add && rows.length >= maxAdditionalServers) throw new Error("HearAlong supports up to four media servers.");
    if (!add && !rows.some(row => row.id === id)) throw new Error("Media server not found.");
    if (existing && !sameServer) queueMediaServerRemoval(configuration, id, existing, true);
    configuration.mediaServers = [
      ...rows.filter(row => row.id !== id),
      {
        id,
        provider,
        url: address,
        serverId,
        serverName: connection.serverName,
        access: sameServer ? existing.access : emptyAccess(),
        mediaPaths: sameServer ? existing.mediaPaths : [],
      },
    ];
    secrets.mediaServerKeys = { ...secrets.mediaServerKeys, [id]: key };
  }, guard);
  advanceMediaServerRevision(id);
  return connection;
}

export async function updateScopedMediaServer(
  store: SetupStore,
  guard: () => void,
  change: (server: NonNullable<StoredConfiguration["mediaServers"]>[number]) => void,
) {
  const id = mediaServerKey();
  if (!id) throw new Error("Media server not found.");
  await store.update(({ configuration }) => {
    const server = configuration.mediaServers?.find(row => row.id === id);
    if (!server) throw new Error("Media server not found.");
    change(server);
  }, guard);
  advanceMediaServerRevision(id);
}

export function checkPrimaryMediaServer(
  configuration: StoredConfiguration,
  provider: MediaProvider,
  url: string,
  serverId?: string,
) {
  rejectDuplicate(configuration, "default", provider, url, serverId);
}
