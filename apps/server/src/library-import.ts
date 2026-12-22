import type { DatabaseSync } from "node:sqlite";
import { setImmediate as yieldToRequests } from "node:timers/promises";
import {
  languageKey,
  languageLabel,
  type CompanionStatus,
  type LibraryAudioTrack,
  type MediaProvider,
} from "@hearalong/shared";
import type { resolveCompanionAudio } from "./media.js";
import { embyAudioStreamOptions, type EmbyItem, type EmbyMediaSource } from "./emby.js";
import { combinedStatus } from "./library-row.js";

export function tracks(value: ReturnType<typeof embyAudioStreamOptions>): LibraryAudioTrack[] {
  return value.map(track => ({
    ...track,
    language: languageKey(track.language),
    languageLabel: languageLabel(track.language),
  }));
}

// The ordinal is local to one import. Reordering or replacing a source
// changes the cache key, invalidating all old companion ordinals together.
function editions(item: EmbyItem): EmbyMediaSource[] {
  const sources = item.MediaSources;
  if (sources && sources.length > 1) return sources;
  const Path = sources?.[0]?.Path ?? item.Path;
  const MediaStreams = sources?.[0]?.MediaStreams ?? item.MediaStreams;
  return [{ ...(Path ? { Path } : {}), ...(MediaStreams ? { MediaStreams } : {}) }];
}

function labelTracks(streams: LibraryAudioTrack[], edition: number, count: number, ticks?: number) {
  if (count === 1) return streams;
  // Source names can contain filenames or paths. Use only the ordinal and the source's own runtime.
  const durationSeconds = ticks && Number.isSafeInteger(ticks) ? Math.round(ticks / 10_000_000) : 0;
  return streams.map(track => ({ ...track, edition, ...(durationSeconds > 0 ? { durationSeconds } : {}) }));
}

export async function inspectEditions(item: EmbyItem, resolve: typeof resolveCompanionAudio, stop: () => boolean) {
  const sources = editions(item);
  const details: LibraryAudioTrack[] = [];
  const outcomes: CompanionStatus[] = [];
  // Each library worker probes just one file at a time, even for box sets.
  for (const [index, source] of sources.entries()) {
    if (stop()) break;
    if (!source.Path) {
      outcomes.push("error");
      continue;
    }
    try {
      const result = await resolve(source.Path);
      if (result.available)
        details.push(...labelTracks(tracks(result.streams), index, sources.length, source.RunTimeTicks));
      outcomes.push(result.available ? "ready" : (result.outcome ?? "error"));
    } catch {
      outcomes.push("error");
    }
  }
  return {
    details: JSON.stringify(details),
    status: combinedStatus(outcomes),
    editionStatuses: sources.length > 1 ? JSON.stringify(outcomes) : null,
  };
}

export async function stageLibraryItems(
  database: DatabaseSync,
  items: EmbyItem[],
  provider: MediaProvider,
  cancelled: () => boolean,
) {
  const stage = database.prepare("INSERT OR REPLACE INTO library_stage VALUES(?,?,?,?,?,?,?,?,?)");
  for (let index = 0; index < items.length && !cancelled(); index++) {
    const item = items[index]!;
    const type = item.Type === "Episode" ? "episode" : "movie";
    const sources = editions(item);
    const cacheKey = sources.length > 1 ? JSON.stringify(sources.map(source => source.Path)) : sources[0]?.Path;
    const primary = sources.flatMap((source, edition) =>
      labelTracks(
        tracks(embyAudioStreamOptions(source.MediaStreams ?? [])),
        edition,
        sources.length,
        source.RunTimeTicks,
      ),
    );
    stage.run(
      `${provider}:${item.Id}`,
      type,
      item.Name ?? "Untitled",
      item.SeriesName ?? null,
      type === "episode" && item.SeriesId ? `${provider}:${item.SeriesId}` : null,
      item.ParentIndexNumber ?? null,
      item.IndexNumber ?? null,
      cacheKey ?? null,
      JSON.stringify(primary),
    );
    if ((index + 1) % 256 === 0) await yieldToRequests();
  }
}
