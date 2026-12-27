import {
  ALL_BROWSE_LANGUAGES,
  languageBase,
  languageKey,
  type CompanionStatus,
  type LibraryAudioTrack,
  type LibraryItem,
  type LibraryMediaType,
} from "@hearalong/shared";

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
  edition_statuses: string | null;
}

export function combinedStatus(statuses: CompanionStatus[]): CompanionStatus {
  return (["ready", "error", "review", "scanning"] as const).find(state => statuses.includes(state)) ?? "missing";
}

export function rowToItem(row: CatalogRow, primaryLanguage: string = ALL_BROWSE_LANGUAGES): LibraryItem {
  const primary = JSON.parse(row.primary_tracks) as LibraryAudioTrack[];
  let companions = JSON.parse(row.companion_tracks) as LibraryAudioTrack[];
  let status = row.companion_status;
  if (
    primaryLanguage !== ALL_BROWSE_LANGUAGES &&
    (row.edition_statuses || companions.some(track => track.edition !== undefined))
  ) {
    const normalize = languageKey(primaryLanguage).includes("-") ? languageKey : languageBase;
    const key = normalize(primaryLanguage);
    const allowed = new Set(primary.filter(track => normalize(track.language) === key).map(track => track.edition));
    companions = companions.filter(track => allowed.has(track.edition));
    if (row.edition_statuses) {
      const outcomes = JSON.parse(row.edition_statuses) as CompanionStatus[];
      status = combinedStatus(outcomes.filter((_, edition) => allowed.has(edition)));
    } else if (!companions.length) {
      // The old aggregate cannot tell a failed probe from a missing companion.
      status = "scanning";
    }
  }
  return {
    id: row.id,
    provider: row.id.split(":", 1)[0] ?? "emby",
    mediaType: row.media_type,
    title: row.title,
    seriesName: row.series_name,
    seriesId: row.series_id,
    seasonNumber: row.season_number,
    episodeNumber: row.episode_number,
    primaryTracks: primary,
    companionTracks: companions,
    companionStatus: status,
  };
}
