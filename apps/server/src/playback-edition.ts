import { createHash } from "node:crypto";
import { itemDetails, type EmbyItem, type EmbySession } from "./emby.js";
import type { EmbyConnection } from "./emby-connection.js";

export const playbackIdentity = (session: EmbySession): string =>
  JSON.stringify([
    session.Id,
    session.UserId,
    session.DeviceId,
    session.NowPlayingItem?.Id,
    session.PlayState?.MediaSourceId,
  ]);

/** Keep provider identifiers and media paths server-side. Some providers omit MediaSourceId. */
export function playbackTarget(
  connection: EmbyConnection,
  session: EmbySession,
  edition: ReturnType<typeof selectEdition>,
) {
  return createHash("sha256")
    .update(
      JSON.stringify([connection.grantSource, playbackIdentity(session), edition?.source?.Id, edition?.mediaPath]),
    )
    .digest("hex");
}

function selectEdition(item: EmbyItem, sourceId?: string) {
  const sources = item.MediaSources ?? [];
  if (sourceId ? sources.filter(source => source.Id === sourceId).length !== 1 : sources.length > 1) return null;
  const source = sourceId ? sources.find(candidate => candidate.Id === sourceId) : sources[0];
  const mediaPath = source?.Path || (!sourceId ? item.Path : undefined);
  if (!mediaPath) return null;
  return {
    item,
    mediaPath,
    source,
    streams: source?.MediaStreams ?? (!sourceId ? item.MediaStreams : undefined),
    durationTicks: source?.RunTimeTicks ?? (sources.length <= 1 ? item.RunTimeTicks : undefined),
  };
}

function catalogEdition(inline: EmbyItem, details: EmbyItem | null, sourceId?: string) {
  if (details?.Id !== inline.Id) return null;
  const edition = selectEdition(details, sourceId);
  // A sparse live receiver can report a replacement before the catalog catches
  // up. An item's top-level Path may describe a different cut on multi-edition titles.
  const single = (inline.MediaSources?.length ?? 0) <= 1 && (details.MediaSources?.length ?? 0) <= 1;
  const selected = inline.MediaSources?.find(source => !sourceId || source.Id === sourceId);
  const livePath = selected?.Path || (single ? inline.Path : undefined);
  return livePath && livePath !== edition?.mediaPath ? null : edition;
}

/** Resolve paths, runtime and track indexes from the same authorized edition. */
export async function playbackEdition(session: EmbySession, connection: EmbyConnection, listener = false) {
  const inline = session.NowPlayingItem;
  if (!inline?.Id) return null;
  const sourceId = session.PlayState?.MediaSourceId;
  const matches = inline.MediaSources?.filter(source => !sourceId || source.Id === sourceId) ?? [];
  if (matches.length > 1) return null;
  const candidate = selectEdition(inline, sourceId);
  if (connection.provider === "plex") return sourceId ? candidate : null;
  if (candidate?.streams?.length && (sourceId || inline.MediaSources?.length === 1)) return candidate;
  const userId = session.UserId || (!listener && connection.provider === "emby" ? connection.profileId : undefined);
  if (!userId) return candidate;
  const details = await itemDetails(inline.Id, userId, connection).catch(() => null);
  return catalogEdition(inline, details, sourceId);
}

/** Call after matching playbackIdentity on a fresh, authorized receiver snapshot. */
export async function verifiedReceiver(
  connection: EmbyConnection,
  session: EmbySession,
  target: string | undefined,
  listener: boolean,
) {
  // Providers may reuse the same source ID after replacing the selected file.
  const edition = await playbackEdition(session, connection, listener);
  return target === playbackTarget(connection, session, edition) ? { session, edition } : null;
}
