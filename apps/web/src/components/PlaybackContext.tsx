import type { useHearAlong } from "../useHearAlong.js";
import { audioStreamLabel } from "./audioStreamLabels.js";

type HearAlongController = ReturnType<typeof useHearAlong>;
type PlayingItem = NonNullable<HearAlongController["status"]["nowPlaying"]>;

export function PlaybackContext({ hearAlong, playing }: { hearAlong: HearAlongController; playing: PlayingItem }) {
  const phone = hearAlong.status.companionAudio.streams.find(
    stream => stream.index === hearAlong.selectedCompanionStreamIndex,
  );
  const television = hearAlong.status.televisionAudio.streams.find(
    stream => stream.index === hearAlong.selectedTelevisionStreamIndex,
  );
  return (
    <section className="playback-context" aria-labelledby="program-title">
      <p className="device-status">
        <span className={hearAlong.unconfirmed ? "status-dot" : "status-dot connected"} aria-hidden="true" />
        <span className="device-label">
          {hearAlong.status.deviceName ?? "Primary playback device"} ·{" "}
          {hearAlong.unconfirmed ? "Status unconfirmed" : playing.paused ? "Paused" : "Playing"}
        </span>
      </p>
      <h1 id="program-title" tabIndex={-1} data-product-view-title>
        {playing.title}
      </h1>
      {playing.subtitle ? <p className="episode-title">{playing.subtitle}</p> : null}
      {phone || television ? (
        <div className="playback-track-summary">
          {phone ? (
            <p>
              <strong>Headphone audio:</strong> {audioStreamLabel(phone)}
            </p>
          ) : null}
          {television ? (
            <p>
              <strong>TV audio:</strong> {audioStreamLabel(television)}
            </p>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
