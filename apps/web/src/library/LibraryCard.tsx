import { useId } from "react";
import { audioStreamLabel } from "../components/audioStreamLabels.js";
import { languageKey, type LibraryItem } from "@hearalong/shared";
import { mediaServerApiUrl } from "../api/mediaServerUrl.js";
import { episodeLabel } from "./libraryTitles.js";

function companionLabel(item: LibraryItem): string {
  if (item.companionStatus === "scanning") return "Companion audio scanning";
  if (item.companionStatus === "review") return "Companion audio needs review";
  if (item.companionStatus === "error") return "Companion audio scan error";
  return "No companion audio";
}

function CompanionAvailability({ item, filter, trackType, titleId }: { item: LibraryItem; filter: string; trackType: string; titleId: string }) {
  const labelId = useId();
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
      <summary aria-labelledby={`${labelId} ${titleId}`}><span id={labelId}>All companion tracks ({tracks.length})</span></summary>
      <ul>{tracks.map(track => <li key={track.index}>{audioStreamLabel(track)}</li>)}</ul>
    </details> : null}
  </>;
}

function artworkUrl(item: LibraryItem): string {
  return mediaServerApiUrl(`/api/library/artwork/${encodeURIComponent(item.id)}`);
}

type CardOptions = {
  showArtwork: boolean;
  companionFilter: string;
  trackType: string;
  ungrouped?: boolean;
};

function LibraryCard({ item, showArtwork, companionFilter, trackType, ungrouped }: CardOptions & { item: LibraryItem }) {
  const titleId = useId();
  const episode = episodeLabel(item);
  const title = ungrouped ? [...new Set([item.seriesName, episode, item.title].filter(Boolean))].join(" · ") : item.title;
  return <li className="media-card" data-status={item.companionStatus} data-library-item-id={item.id}>
    <article aria-labelledby={titleId}>
      {showArtwork ? <div className="media-card-artwork" aria-hidden="true">
        <span className="media-card-fallback">{item.title.slice(0, 1).toLocaleUpperCase()}</span>
        <img src={artworkUrl(item)} alt="" loading="lazy" onError={(event) => { event.currentTarget.hidden = true; }} />
      </div> : null}
      <div className="media-card-copy">
        {episode && !ungrouped ? <p className="episode-number" aria-hidden="true">{episode}</p> : null}
        {item.mediaType === "episode" && !ungrouped ? <h5 id={titleId} data-library-title tabIndex={-1}>
          <span className="sr-only">{item.seriesName ?? "Other television"} · {episode} ·</span>{" "}{title}
        </h5> : <h4 id={titleId} data-library-title tabIndex={-1}>{title}</h4>}
        <CompanionAvailability item={item} filter={companionFilter} trackType={trackType} titleId={titleId} />
      </div>
    </article>
  </li>;
}

export function LibraryCards({ items, ...options }: CardOptions & { items: LibraryItem[] }) {
  return <ul className={options.showArtwork ? "media-card-grid" : "media-card-grid compact-media-list"}>
    {items.map(item => <LibraryCard key={item.id} item={item} {...options} />)}
  </ul>;
}
