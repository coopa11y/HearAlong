import type { DatabaseSync } from "node:sqlite";
import { setImmediate as yieldToRequests } from "node:timers/promises";
import { languageKey, languageLabel, type LibraryAudioTrack, type MediaProvider } from "@hearalong/shared";
import { embyAudioStreamOptions, type EmbyItem } from "./emby.js";

export function tracks(value: ReturnType<typeof embyAudioStreamOptions>): LibraryAudioTrack[] {
  return value.map(track => ({ ...track, language: languageKey(track.language), languageLabel: languageLabel(track.language) }));
}

export async function stageLibraryItems(database: DatabaseSync, items: EmbyItem[], provider: MediaProvider, cancelled: () => boolean) {
  const stage = database.prepare("INSERT OR REPLACE INTO library_stage VALUES(?,?,?,?,?,?,?,?,?)");
  for (let index = 0; index < items.length && !cancelled(); index++) {
    const item = items[index]!;
    const type = item.Type === "Episode" ? "episode" : "movie";
    const source = item.MediaSources?.[0];
    stage.run(`${provider}:${item.Id}`, type, item.Name ?? "Untitled", item.SeriesName ?? null,
      type === "episode" && item.SeriesId ? `${provider}:${item.SeriesId}` : null, item.ParentIndexNumber ?? null,
      item.IndexNumber ?? null, item.Path ?? null, JSON.stringify(tracks(embyAudioStreamOptions(source?.MediaStreams ?? item.MediaStreams ?? []))));
    if ((index + 1) % 256 === 0) await yieldToRequests();
  }
}
