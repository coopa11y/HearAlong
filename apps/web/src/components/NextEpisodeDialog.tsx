import type { NowPlaying } from "@hearalong/shared";
import { SettingsDialog } from "../setup/SettingsDialog.js";

export function NextEpisodeDialog({
  item,
  onContinue,
  onStop,
}: {
  item: NowPlaying;
  onContinue: () => void;
  onStop: () => void;
}) {
  return (
    <SettingsDialog
      className=""
      title="Continue companion audio?"
      titleId="next-episode-title"
      onClose={onStop}
      closeLabel="Stop listening"
      focusFallback="[data-product-view-title], #product-open-settings"
    >
      <p>
        Primary playback started <strong>{item.subtitle ?? item.title}</strong>.
      </p>
      <p>
        Continue with the matching companion audio. Stop listening or press Escape to end headphone audio on this
        device.
      </p>
      <button className="primary-action" type="button" onClick={onContinue}>
        Continue companion audio
      </button>
    </SettingsDialog>
  );
}
