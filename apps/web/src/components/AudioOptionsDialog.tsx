import { useState, type RefObject } from "react";
import type { AudioStreamOption } from "@hearalong/shared";
import type { useHearAlong } from "../useHearAlong.js";
import { audioStreamLabel } from "./audioStreamLabels.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { PendingButton } from "./PendingButton.js";

type HearAlongController = ReturnType<typeof useHearAlong>;
const TIMING_STEP_MS = 100;

function AudioStreamSelect({ label, value, streams, onChange }: {
  label: string;
  value: number | null;
  streams: AudioStreamOption[];
  onChange: (streamIndex: number) => void;
}) {
  const reported = streams.some(stream => stream.index === value);
  return (
    <label className="field">
      <span>{label}</span>
      <select value={reported ? value ?? "" : ""} disabled={streams.length === 0} onChange={(event) => onChange(Number(event.target.value))}>
        {streams.length === 0 ? <option value="">Unavailable</option> : null}
        {streams.length > 0 && !reported ? <option value="" disabled>Current track not reported</option> : null}
        {streams.map((stream) => (
          <option key={stream.index} value={stream.index}>{audioStreamLabel(stream)}</option>
        ))}
      </select>
    </label>
  );
}

export function AudioOptionsDialog({ hearAlong, onClose, returnFocusRef }: {
  hearAlong: HearAlongController;
  onClose: () => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const [timingOpen, setTimingOpen] = useState(false);
  const { status } = hearAlong;

  return (
    <SettingsDialog className="" title="Audio options" titleId="audio-options-title" onClose={onClose} returnFocusRef={returnFocusRef}>
        {status.availableSessions.length > 1 ? (
          <label className="field">
            <span>Playback device</span>
            <select value={status.sessionId ?? ""} onChange={(event) => hearAlong.selectSession(event.target.value)}>
              {status.availableSessions.map((session) => (
                <option key={session.id} value={session.id}>{session.deviceName} — {session.title}{session.paused ? " (paused)" : ""}</option>
              ))}
            </select>
          </label>
        ) : null}

        <AudioStreamSelect
          label="Headphone audio · this device"
          value={hearAlong.selectedCompanionStreamIndex}
          streams={status.companionAudio.streams}
          onChange={hearAlong.changeCompanionStream}
        />
        {hearAlong.canControl !== false && status.supportsRemoteAudioSelection !== false ? <AudioStreamSelect
          label={`TV audio${status.deviceName ? ` · ${status.deviceName}` : ""}`}
          value={hearAlong.selectedTelevisionStreamIndex}
          streams={status.televisionAudio.streams}
          onChange={(index) => void hearAlong.changeTelevisionStream(index)}
        /> : null}
        {hearAlong.dialogError ? <p className="notice" role="alert">{hearAlong.dialogError}</p> : null}

        <section className="timing-section">
          <button
            className="disclosure-button"
            type="button"
            aria-expanded={timingOpen}
            aria-controls="timing-controls"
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
              <button className="text-button" type="button" disabled={hearAlong.offsetMs === 0} onClick={() => hearAlong.adjustOffset(-hearAlong.offsetMs)}>Reset timing</button>
              <p>Later makes you hear each sound after it would normally play; earlier makes you hear it sooner.</p>
            </div>
          ) : null}
        </section>
        {hearAlong.joined ? (
          <section className="repair-section">
            <h3>Playback recovery</h3>
            <p>If companion audio is silent or stopped after unlocking this device, repair and resynchronize it.</p>
            <PendingButton className="text-button" pending={hearAlong.recovering} pendingLabel="Repairing companion audio…"
              onClick={() => void hearAlong.repairPlayback()}>Repair companion audio</PendingButton>
            <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{hearAlong.announcement}</p>
          </section>
        ) : null}
        <p className="immediate-note">Changes apply immediately.</p>
    </SettingsDialog>
  );
}
