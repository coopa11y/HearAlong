import type { EmbyItem, EmbyMediaSource, EmbyMediaStream, EmbySession } from "./emby.js";

export const plexCatalogProfile = "plex-token-library";
export interface PlexClient {
  machineIdentifier?: string;
  name?: string;
  title?: string;
  protocolCapabilities?: string;
}
interface PlexStream {
  id?: number | string;
  index?: number;
  streamType?: number;
  languageCode?: string;
  title?: string;
  displayTitle?: string;
  extendedDisplayTitle?: string;
  visualImpaired?: boolean;
  selected?: boolean | number;
}
interface PlexMedia {
  id?: number | string;
  duration?: number;
  selected?: boolean | number;
  Part?: Array<{ id?: number | string; file?: string; duration?: number; Stream?: PlexStream[] }>;
}
export interface PlexMetadata {
  ratingKey?: string;
  type?: string;
  title?: string;
  grandparentTitle?: string;
  grandparentRatingKey?: string;
  index?: number;
  parentIndex?: number;
  duration?: number;
  viewOffset?: number;
  sessionKey?: string;
  Media?: PlexMedia[];
  Session?: { id?: string };
  User?: { id?: number | string };
  Player?: PlexClient & { state?: string; product?: string };
}

export const plexId = (value: unknown): string | undefined => {
  const id = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof id === "string" && /^[\w-]{1,128}$/.test(id) ? id : undefined;
};
const ticks = (ms: unknown) =>
  typeof ms === "number" && Number.isSafeInteger(ms) && ms >= 0 && ms <= Number.MAX_SAFE_INTEGER / 10_000
    ? ms * 10_000
    : undefined;
const selected = (value: unknown) => value === true || value === 1;
const rows = <T>(value: T[] | undefined) => (Array.isArray(value) ? value.filter(Boolean) : []);
const value = <K extends string, T>(key: K, field: T | undefined): Partial<Record<K, T>> =>
  field === undefined ? {} : ({ [key]: field } as Record<K, T>);

function plexTrack(row: PlexStream): EmbyMediaStream[] {
  if (row.streamType !== 2 || typeof row.index !== "number" || !Number.isSafeInteger(row.index) || row.index < 0)
    return [];
  return [
    {
      Index: row.index,
      Type: "Audio",
      ...value("Language", row.languageCode),
      ...value("Title", row.title),
      ...value("DisplayTitle", row.extendedDisplayTitle ?? row.displayTitle),
      ...value("ProviderStreamId", plexId(row.id)),
      IsVisualImpaired: selected(row.visualImpaired),
    },
  ];
}

function plexSource(media: PlexMedia, reportedDuration?: number): EmbyMediaSource | undefined {
  // Plex can combine multiple files with a single timeline. Do not guess the offset in a split item.
  const parts = rows(media.Part);
  const part = parts[0];
  const id = plexId(part?.id);
  if (parts.length !== 1 || !part?.file || !id) return;
  const streams = rows(part.Stream);
  const selectedTracks = streams.filter(stream => selected(stream.selected)).flatMap(plexTrack);
  const audioStreams = streams.flatMap(plexTrack);
  return {
    Id: id,
    Path: part.file,
    ...value("RunTimeTicks", ticks(part.duration ?? media.duration ?? reportedDuration)),
    ...value("DefaultAudioStreamIndex", selectedTracks.length === 1 ? selectedTracks[0]?.Index : undefined),
    MediaStreams: new Set(audioStreams.map(stream => stream.Index)).size === audioStreams.length ? audioStreams : [],
  };
}

export function plexItem(row: PlexMetadata): EmbyItem | undefined {
  const id = plexId(row.ratingKey);
  if (!id || (row.type !== "movie" && row.type !== "episode")) return;
  const sources = rows(row.Media).flatMap(media => {
    const source = plexSource(media, row.duration);
    return source ? [source] : [];
  });
  return {
    Id: id,
    Type: row.type === "movie" ? "Movie" : "Episode",
    ...value("Name", row.title),
    ...value("SeriesName", row.grandparentTitle),
    ...value("SeriesId", plexId(row.grandparentRatingKey)),
    ...value("IndexNumber", row.index),
    ...value("ParentIndexNumber", row.parentIndex),
    ...value("RunTimeTicks", ticks(row.duration)),
    MediaSources: sources,
    ...value("Path", sources.length === 1 ? sources[0]?.Path : undefined),
  };
}

export function plexClientCanControl(row: PlexClient | undefined): boolean {
  return (
    typeof row?.protocolCapabilities === "string" &&
    row.protocolCapabilities
      .split(",")
      .map(value => value.trim())
      .includes("playback")
  );
}

function playingEdition(row: PlexMetadata): EmbyMediaSource | undefined {
  const media = rows(row.Media);
  const playing = media.length === 1 ? media : media.filter(source => selected(source.selected));
  return playing.length === 1 && playing[0] ? plexSource(playing[0], row.duration) : undefined;
}

export function plexSession(row: PlexMetadata, clients: ReadonlyMap<string, PlexClient>): EmbySession | undefined {
  const id = plexId(row.Session?.id) ?? plexId(row.sessionKey);
  const state = row.Player?.state;
  const position = ticks(row.viewOffset);
  const item = plexItem(row);
  if (!id || !item || state === "stopped") return;
  // A known receiver with incomplete timing is not a stopped episode.
  // Leave missing fields absent so the shared timing check can request a retry.
  const paused = state === "playing" ? false : state === "paused" || state === "buffering" ? true : undefined;
  const device = plexId(row.Player?.machineIdentifier);
  const edition = playingEdition(row);
  const control = Boolean(device && plexClientCanControl(clients.get(device)));
  return {
    Id: id,
    ...value("UserId", plexId(row.User?.id)),
    ...value("DeviceId", device),
    ...value("DeviceName", row.Player?.title),
    ...value("Client", row.Player?.product),
    SupportsRemoteControl: control,
    SupportedCommands:
      control && edition?.MediaStreams?.some(track => track.ProviderStreamId) ? ["SetAudioStreamIndex"] : [],
    // No catalog fallback: its first file might not be the currently playing version.
    NowPlayingItem: { ...item, MediaSources: edition ? [edition] : [], ...value("Path", edition?.Path ?? "") },
    PlayState: {
      ...value("PositionTicks", position),
      ...value("IsPaused", paused),
      ...value("MediaSourceId", edition?.Id),
      ...value("AudioStreamIndex", edition?.DefaultAudioStreamIndex),
    },
  };
}
