import type { CompanionStatus, LibraryAudioTrack, LibraryItem, LibraryMediaType } from "@hearalong/shared";

export interface CatalogRow {
  id: string;
  media_type: LibraryMediaType;
  title: string;
  series_name: string | null;
  series_id: string | null;
  season_number: number | null;
  episode_number: number | null;
  media_path: string | null;
  primary_tracks: string;
  companion_tracks: string;
  companion_status: CompanionStatus;
}

export function rowToItem(row: CatalogRow): LibraryItem {
  return {
    id: row.id,
    provider: row.id.split(":", 1)[0] ?? "emby",
    mediaType: row.media_type,
    title: row.title,
    seriesName: row.series_name,
    seriesId: row.series_id,
    seasonNumber: row.season_number,
    episodeNumber: row.episode_number,
    primaryTracks: JSON.parse(row.primary_tracks) as LibraryAudioTrack[],
    companionTracks: JSON.parse(row.companion_tracks) as LibraryAudioTrack[],
    companionStatus: row.companion_status,
  };
}
