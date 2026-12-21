import { actions } from "../messages.js";
import { useState, type RefObject } from "react";
import type { AudioStreamOption } from "@hearalong/shared";
import type { useHearAlong } from "../useHearAlong.js";
import { audioStreamLabel } from "./audioStreamLabels.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { PendingButton, WorkingLabel } from "./PendingButton.js";

type HearAlongController = ReturnType<typeof useHearAlong>;
const TIMING_STEP_MS = 100;

function AudioStreamSelect({ label, value, streams, locked, onChange }: {
  label: string;
  value: number | null;
  streams: AudioStreamOption[];
  locked: boolean;
  onChange: (streamIndex: number) => void;
}) {
  const reported = streams.find(stream => stream.index === value);
  return (
    <label className="field">
      <span>{label}</span>
      <select value={reported ? value ?? "" : ""} disabled={streams.length === 0}
        aria-disabled={locked || undefined} aria-describedby={locked ? "pending-audio-action" : undefined}
        onChange={(event) => { if (!locked) onChange(Number(event.target.value)); }}>
        {streams.length === 0 ? <option value="">Unavailable</option> : null}
        {streams.length > 0 && !reported ? <option value="" disabled>Current track not reported</option> : null}
        {streams.map((stream) => (
          <option key={stream.index} disabled={locked && stream.index !== value} value={stream.index}>{audioStreamLabel(stream)}</option>
        ))}
      </select>
      {reported ? <span className="audio-choice" aria-hidden="true">{audioStreamLabel(reported)}</span> : null}
    </label>
  );
}

function DeviceChooser({ hearAlong, onClose }: { hearAlong: HearAlongController; onClose: () => void }) {
  const { status, choosingDevice, selectedSessionId, connecting, changingTrack, transitioning } = hearAlong;
  const { availableSessions } = status;
  // Keep the focused control mounted once a choice was offered, even if the
  // missing receiver returns or the selection leaves one session in the list.
  const [hadDevices, setHadDevices] = useState(false);
  if (!hadDevices && availableSessions.length > (status.nowPlaying ? 1 : 0)) setHadDevices(true);
  const device = availableSessions.find(item => item.id === selectedSessionId);
  return <>
    {hadDevices ? <>
      <label className="field">
        <span>Playback device</span>
        <select value={device?.id ?? ""} aria-busy={choosingDevice || undefined} aria-describedby="device-change-note"
          onChange={(event) => hearAlong.selectSession(event.target.value)}>
          {!device ? <option value="" disabled>{selectedSessionId ? "Device unavailable" : "Choose a device"}</option> : null}
          {availableSessions.map((session) => (
            <option key={session.id} value={session.id}>{session.deviceName} — {session.title}{session.paused ? " (paused)" : ""}</option>
          ))}
        </select>
        {device ? <span className="audio-choice" aria-hidden="true">{device.deviceName} — {device.title}{device.paused ? " (paused)" : ""}</span> : null}
      </label>
      <p id="device-change-note">Switching devices ends the current headphone connection. Join again on the new device.</p>
    </> : null}
    <div id="pending-audio-action" role="status">
      {choosingDevice ? <WorkingLabel>Checking playback device…</WorkingLabel>
        : connecting || transitioning ? <WorkingLabel>Connecting headphones. Track choices will be available after connection.</WorkingLabel>
          : changingTrack ? <WorkingLabel>{`Changing ${changingTrack} audio…`}</WorkingLabel>
            : device && status.sessionId === device.id && hadDevices ? <>Playback device: {device.deviceName}</>
              : !status.nowPlaying && !hearAlong.dialogError ? status.companionAudio.reason : null}
    </div>
    {connecting || transitioning ? <button type="button" className="secondary-action" onClick={() => {
      hearAlong.leave();
      onClose();
    }}>{actions.cancelJoin}</button> : null}
  </>;
}

export function AudioOptionsDialog({ hearAlong, onClose, returnFocusRef }: {
  hearAlong: HearAlongController;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const [timingOpen, setTimingOpen] = useState(false);
  const { status, choosingDevice, connecting, changingTrack, transitioning } = hearAlong;
  const locked = connecting || Boolean(changingTrack) || transitioning || choosingDevice;

  return (
    <SettingsDialog className="" title="Audio options" titleId="audio-options-title" onClose={onClose} returnFocusRef={returnFocusRef} focusFallback="[data-product-view-title]">
        <DeviceChooser hearAlong={hearAlong} onClose={onClose} />
        <AudioStreamSelect
          label="Headphone audio · this device"
          locked={locked}
          value={hearAlong.selectedCompanionStreamIndex}
          streams={status.companionAudio.streams}
          onChange={hearAlong.changeCompanionStream}
        />
        {hearAlong.canControl !== false && status.supportsRemoteAudioSelection !== false ? <AudioStreamSelect
          label={`TV audio${status.deviceName ? ` · ${status.deviceName}` : ""}`}
          value={hearAlong.selectedTelevisionStreamIndex}
          locked={locked}
          streams={status.televisionAudio.streams}
          onChange={(index) => void hearAlong.changeTelevisionStream(index)}
        /> : null}
        {hearAlong.dialogError ? <p className="notice" role="alert">{hearAlong.dialogError}</p> : null}

        <section className="timing-section">
          <button
            className="disclosure-button"
            type="button"
            aria-expanded={timingOpen}
            aria-controls={timingOpen ? "timing-controls" : undefined}
            onClick={() => setTimingOpen((open) => !open)}
          >
            <span>Timing adjustment</span><span aria-hidden="true">{timingOpen ? "−" : "+"}</span>
          </button>
          {timingOpen ? (
            <div id="timing-controls" className="timing-controls">
              <p>Adjust the selected HearAlong track if it is ahead of or behind the television. Each press changes timing by {TIMING_STEP_MS} ms.</p>
              <div>
                <button type="button" onClick={() => hearAlong.adjustOffset(-TIMING_STEP_MS)}>Companion audio earlier</button>
                <button type="button" onClick={() => hearAlong.adjustOffset(TIMING_STEP_MS)}>Companion audio later</button>
              </div>
              <p className="offset-readout" aria-live="polite">
                {hearAlong.offsetMs === 0 ? "No timing adjustment" : `Headphone audio ${Math.abs(hearAlong.offsetMs)} ms ${hearAlong.offsetMs < 0 ? "earlier" : "later"}`}
              </p>
              <button className="text-button" type="button" aria-disabled={hearAlong.offsetMs === 0 || undefined}
                onClick={() => { if (hearAlong.offsetMs !== 0) hearAlong.adjustOffset(-hearAlong.offsetMs); }}>Reset timing</button>
              <p>Later makes you hear each sound after it would normally play; earlier makes you hear it sooner.</p>
            </div>
          ) : null}
        </section>
        {hearAlong.joined && !locked ? (
          <section className="repair-section">
            <h3>Playback recovery</h3>
            <p>If companion audio is silent or stopped after unlocking this device, repair and resynchronize it.</p>
            <PendingButton className="text-button" pending={hearAlong.recovering} pendingLabel="Repairing companion audio…"
              onClick={() => void hearAlong.repairPlayback()}>Repair companion audio</PendingButton>
            <p className="sr-only" aria-live="polite" aria-atomic="true">{hearAlong.announcement}</p>
          </section>
        ) : null}
        <p className="immediate-note">Changes apply immediately.</p>
    </SettingsDialog>
  );
}
