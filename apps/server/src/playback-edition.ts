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

/** Resolve paths, runtime and track indexes from the same authorized edition. */
export async function playbackEdition(session: EmbySession, connection: EmbyConnection, listener = false) {
  const inline = session.NowPlayingItem;
  if (!inline) return null;
  const sourceId = session.PlayState?.MediaSourceId;
  const candidate = selectEdition(inline, sourceId);
  if (connection.provider === "plex") return sourceId ? candidate : null;
  if (candidate?.streams?.length && (sourceId || inline.MediaSources?.length === 1)) return candidate;
  const userId = session.UserId || (!listener && connection.provider === "emby" ? connection.profileId : undefined);
  if (!userId) return candidate;
  const details = await itemDetails(inline.Id, userId, connection).catch(() => null);
  return details?.Id === inline.Id ? selectEdition(details, sourceId) : null;
}

/** Call after matching playbackIdentity on a fresh, authorized receiver snapshot. */
export async function sameReceiverEdition(
  connection: EmbyConnection,
  session: EmbySession,
  target: string | undefined,
  listener: boolean,
): Promise<boolean> {
  // playbackIdentity already includes a reported source ID. Without one, the
  // same session and item can point to a new cut after a slow operation.
  if (session.PlayState?.MediaSourceId) return true;
  const edition = await playbackEdition(session, connection, listener);
  if (target !== playbackTarget(connection, session, edition)) return false;
  // Sparse receiver data can precede a catalog update. Never let a stale
  // metadata response override a conflicting path from the live session.
  const inline = session.NowPlayingItem;
  const sources = inline?.MediaSources ?? [];
  const path = sources.length <= 1 ? sources[0]?.Path || inline?.Path : undefined;
  return !edition || !path || path === edition.mediaPath;
}
