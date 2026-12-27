import type { LibraryItem } from "@hearalong/shared";

export function episodeLabel(item: LibraryItem): string | null {
  if (item.mediaType !== "episode") return null;
  const season = item.seasonNumber == null ? null : `S${String(item.seasonNumber).padStart(2, "0")}`;
  const episode = item.episodeNumber == null ? null : `E${String(item.episodeNumber).padStart(2, "0")}`;
  return [season, episode].filter(Boolean).join("") || "Episode";
}

export function focusLibraryTitle(results: HTMLElement | null, id: string) {
  const cards = results?.querySelectorAll<HTMLElement>("[data-library-item-id]");
  const card = cards && Array.from(cards).find(element => element.dataset.libraryItemId === id);
  const series = card?.closest<HTMLDetailsElement>(".series-group");
  if (series) series.open = true;
  (
    card?.querySelector<HTMLElement>("[data-library-title]") ??
    results?.querySelector<HTMLElement>("#library-results-heading")
  )?.focus();
}
