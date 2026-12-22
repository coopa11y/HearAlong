import { actions } from "../messages.js";
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { useHearAlong } from "../useHearAlong.js";
import { HeadphonesIcon, PauseIcon, PlayIcon } from "./Icons.js";
import { audioStreamLabel } from "./audioStreamLabels.js";
import { SYNC_TOLERANCE_MS } from "../session/playbackCorrection.js";
import { mediaProviderName } from "@hearalong/shared";
import { PendingButton, WorkingLabel } from "./PendingButton.js";
import { listeningLabels } from "./listeningState.js";

type HearAlongController = ReturnType<typeof useHearAlong>;
type PlayingItem = NonNullable<HearAlongController["status"]["nowPlaying"]>;

export function PlaybackRecoveryNotice({ hearAlong, returnFocusRef }: {
  hearAlong: HearAlongController;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const returnFocus = useRef(false);
  const { resumeRequired, recovering, repairPlayback } = hearAlong;
  useEffect(() => {
    if (!resumeRequired && returnFocus.current) {
      returnFocus.current = false;
      if (document.activeElement === document.body) returnFocusRef.current?.focus();
    }
  }, [resumeRequired, returnFocusRef]);
  if (!resumeRequired) return null;
  return (
    <section className="notice recovery-notice">
      <h2>Companion audio needs to resume</h2>
      <p>Your device or browser interrupted the audio. Resume it and HearAlong will synchronize with primary playback again.</p>
      <PendingButton className="secondary-action" pending={recovering} pendingLabel="Resuming headphone audio…" onClick={event => {
        returnFocus.current = document.activeElement === event.currentTarget;
        void repairPlayback();
      }}>Resume headphone audio</PendingButton>
    </section>
  );
}

function PlaybackContext({ hearAlong, playing }: { hearAlong: HearAlongController; playing: PlayingItem }) {
  const phone = hearAlong.status.companionAudio.streams.find(stream => stream.index === hearAlong.selectedCompanionStreamIndex);
  const television = hearAlong.status.televisionAudio.streams.find(stream => stream.index === hearAlong.selectedTelevisionStreamIndex);
  return (
    <section className="playback-context" aria-labelledby="program-title">
      <p className="device-status"><span className={hearAlong.unconfirmed ? "status-dot" : "status-dot connected"} aria-hidden="true" /><span className="device-label">{hearAlong.status.deviceName ?? "Primary playback device"} · {hearAlong.unconfirmed ? "Status unconfirmed" : playing.paused ? "Paused" : "Playing"}</span></p>
      <h1 id="program-title" tabIndex={-1} data-product-view-title>{playing.title}</h1>
      {playing.subtitle ? <p className="episode-title">{playing.subtitle}</p> : null}
      {phone || television ? <div className="playback-track-summary">
        {phone ? <p><strong>Headphone audio:</strong> {audioStreamLabel(phone)}</p> : null}
        {television ? <p><strong>TV audio:</strong> {audioStreamLabel(television)}</p> : null}
      </div> : null}
    </section>
  );
}

export function EmptyPlayback({ hearAlong, noPlaybackGrant = false }: { hearAlong: HearAlongController; noPlaybackGrant?: boolean }) {
  const heading = noPlaybackGrant ? "No playback access to this server"
    : hearAlong.status.state === "unavailable" ? "Playback access unavailable"
    : hearAlong.loading || hearAlong.choosingDevice ? <WorkingLabel>Looking for playback</WorkingLabel>
    : hearAlong.joined ? "Waiting for playback" : "Nothing is playing";
  return (
    <section className="empty-state" aria-live="polite">
      <HeadphonesIcon />
      <h1 tabIndex={-1} data-product-view-title>{heading}</h1>
      <p>{mediaProviderName(hearAlong.status.provider)}{hearAlong.status.deviceName ? ` · ${hearAlong.status.deviceName}` : ""}</p>
      <p>{noPlaybackGrant ? "Ask a HearAlong administrator to link a media-server profile or shared playback device for your account." : hearAlong.status.companionAudio.reason}</p>
      {hearAlong.joined || hearAlong.connecting ? <button type="button" className="primary-action stop-audio" onClick={hearAlong.leave}>
        {hearAlong.joined ? actions.stop : actions.cancelJoin}
      </button> : null}
    </section>
  );
}

function TvPlaybackButton({ paused, toggle }: { paused: boolean; toggle: () => Promise<void> }) {
  const [command, setCommand] = useState<"pause" | "resume">();
  const resuming = command === "resume" || (!command && paused);
  async function send() {
    setCommand(paused ? "resume" : "pause");
    try { await toggle(); }
    finally { setCommand(undefined); }
  }
  return <PendingButton className="secondary-action" pending={Boolean(command)} icon={resuming ? <PlayIcon /> : <PauseIcon />}
    pendingLabel={resuming ? "Resuming TV…" : "Pausing TV…"}
    onClick={() => void send()}>{resuming ? "Resume TV" : "Pause TV"}</PendingButton>;
}

function ConnectionIndicators({ hearAlong }: { hearAlong: HearAlongController }) {
  const syncLabel = Math.abs(hearAlong.driftMs) <= SYNC_TOLERANCE_MS && !hearAlong.recovering && !hearAlong.resumeRequired
    ? "In sync" : "Adjusting synchronization";
  const suspended = hearAlong.listeningState === "suspended";
  return <>
    <p className="connection-state" role="status">{hearAlong.unconfirmed ? <WorkingLabel>Reconnecting to TV</WorkingLabel>
      : suspended ? listeningLabels.suspended : hearAlong.resumeRequired ? null : hearAlong.transitioning || hearAlong.changingTrack === "headphone"
        ? <WorkingLabel>Connecting headphones…</WorkingLabel> : "Companion audio connected"}</p>
    {!hearAlong.unconfirmed && !hearAlong.resumeRequired && !hearAlong.transitioning && !suspended ? <p className="sync-state">{syncLabel}</p> : null}
  </>;
}

function PlaybackAction({ hearAlong, playing }: { hearAlong: HearAlongController; playing: PlayingItem }) {
  const joinButton = useRef<HTMLButtonElement>(null);
  const stopButton = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"join" | "stop" | null>(null);
  useLayoutEffect(() => {
    const expected = hearAlong.joined ? "stop" : "join";
    if (focusAfter.current !== expected) return;
    focusAfter.current = null;
    if (document.activeElement === document.body) (hearAlong.joined ? stopButton : joinButton).current?.focus();
  }, [hearAlong.joined]);

  if (!hearAlong.status.companionAudio.available && !hearAlong.joined && !hearAlong.connecting) {
    return (
      <section className="notice unavailable" aria-live="polite">
        <h2>Companion audio unavailable</h2>
        <p>{hearAlong.status.companionAudio.reason ?? "Choose another item or try again when a headphone track is available."}</p>
      </section>
    );
  }
  if (!hearAlong.joined) {
    return (
      <section className="join-state">
        <button ref={joinButton} className="primary-action" type="button" aria-disabled={(hearAlong.unconfirmed || Boolean(hearAlong.changingTrack)) && !hearAlong.connecting || undefined} onClick={(event) => {
          if (hearAlong.connecting) { hearAlong.leave(); return; }
          if (hearAlong.unconfirmed || hearAlong.changingTrack) return;
          focusAfter.current = document.activeElement === event.currentTarget ? "stop" : null;
          void hearAlong.join();
        }}><HeadphonesIcon /> {hearAlong.connecting ? actions.cancelJoin : actions.join}</button>
        <div role="status">{hearAlong.connecting ? <p><WorkingLabel>Connecting headphones…</WorkingLabel></p> : null}</div>
        <p>Audio plays through this device. Connect headphones for private listening.</p>
      </section>
    );
  }

  return (
    <section className="listening-state">
      <ConnectionIndicators hearAlong={hearAlong} />
      <button ref={stopButton} className="primary-action stop-audio" type="button" onClick={(event) => {
        focusAfter.current = document.activeElement === event.currentTarget ? "join" : null;
        hearAlong.leave();
      }}>{actions.stop}</button>
      {hearAlong.canControl !== false && !hearAlong.unconfirmed && !hearAlong.transitioning && !hearAlong.changingTrack ? <div className="tv-controls" role="group" aria-label="TV controls">
        <TvPlaybackButton paused={playing.paused} toggle={hearAlong.toggleTvPlayback} />
      </div> : null}
    </section>
  );
}

export function ActivePlayback({ hearAlong, playing, onOpenAudioOptions, audioOptionsButtonRef }: {
  hearAlong: HearAlongController;
  playing: PlayingItem;
  onOpenAudioOptions: () => void;
  audioOptionsButtonRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <>
      <PlaybackContext hearAlong={hearAlong} playing={playing} />
      <PlaybackAction hearAlong={hearAlong} playing={playing} />
      <button ref={audioOptionsButtonRef} className="secondary-action" type="button" onClick={onOpenAudioOptions}>Audio options…</button>
    </>
  );
}
