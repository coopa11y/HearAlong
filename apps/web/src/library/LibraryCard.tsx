import { languageKey, type LibraryItem } from "@hearalong/shared";
import { mediaServerApiUrl } from "../api/mediaServerUrl.js";
import { episodeLabel } from "./libraryTitles.js";

function companionLabel(item: LibraryItem): string {
  if (item.companionStatus === "scanning") return "Companion audio scanning";
  if (item.companionStatus === "review") return "Companion audio needs review";
  if (item.companionStatus === "error") return "Companion audio scan error";
  return "No companion audio";
}

function CompanionAvailability({ item, filter, trackType }: { item: LibraryItem; filter: string; trackType: string }) {
  const tracks = item.companionTracks;
  const requested = languageKey(filter);
  const matches = tracks.filter(track => {
    const lang = languageKey(track.language);
    return (filter === "any" || (requested.includes("-") ? lang === requested : lang.split("-", 1)[0] === requested))
      && (trackType === "any" || track.audioDescription === (trackType === "description"));
  });
  const match = matches.find(track => track.audioDescription) ?? matches[0] ?? tracks[0];
  const label = match ? match.languageLabel + (match.audioDescription ? " audio description" : "") : companionLabel(item);
  return <>
    <p className={`companion-state ${item.companionStatus}`}>{label}</p>
    {tracks.length > 1 ? <details className="media-card-tracks">
      <summary>All companion tracks ({tracks.length})</summary>
      <ul>{tracks.map(track => <li key={track.index}>{track.label}{track.audioDescription ? " · Audio description" : ""}</li>)}</ul>
    </details> : null}
  </>;
}

function artworkUrl(item: LibraryItem): string {
  return mediaServerApiUrl(`/api/library/artwork/${encodeURIComponent(item.id)}`);
}

export function LibraryCards({ items, showCompanion, showArtwork = true, companionFilter = "any", trackType = "any", ungrouped = false }: {
  items: LibraryItem[]; showCompanion: boolean; showArtwork?: boolean; companionFilter?: string; trackType?: string; ungrouped?: boolean;
}) {
  return <ul className={showArtwork ? "media-card-grid" : "media-card-grid compact-media-list"}>
    {items.map((item) => {
      const titleId = `library-title-${item.id.replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
      const episode = episodeLabel(item);
      const title = ungrouped ? [...new Set([item.seriesName, episode, item.title].filter(Boolean))].join(" · ") : item.title;
      return <li className="media-card" key={item.id} data-status={item.companionStatus} data-library-item-id={item.id}>
        <article aria-labelledby={titleId}>
          {showArtwork ? <div className="media-card-artwork" aria-hidden="true">
            <span className="media-card-fallback">{item.title.slice(0, 1).toLocaleUpperCase()}</span>
            <img src={artworkUrl(item)} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
          </div> : null}
          <div className="media-card-copy">
            {episode && !ungrouped ? <p className="episode-number">{episode}</p> : null}
            {item.mediaType === "episode" && !ungrouped ? <h4 id={titleId} tabIndex={-1}>{title}</h4> : <h3 id={titleId} tabIndex={-1}>{title}</h3>}
            {showCompanion ? <CompanionAvailability item={item} filter={companionFilter} trackType={trackType} /> : null}
          </div>
        </article>
      </li>;
    })}
  </ul>;
}
