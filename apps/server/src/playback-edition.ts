import { itemDetails, type EmbyItem, type EmbySession } from "./emby.js";
import type { EmbyConnection } from "./emby-connection.js";

function selectEdition(item: EmbyItem, sourceId?: string) {
  const sources = item.MediaSources ?? [];
  if (sourceId ? sources.filter(source => source.Id === sourceId).length !== 1 : sources.length > 1) return null;
  const source = sourceId ? sources.find(candidate => candidate.Id === sourceId) : sources[0];
  const mediaPath = source?.Path || (!sourceId ? item.Path : undefined);
  if (!mediaPath) return null;
  return {
    item, mediaPath, source,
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
