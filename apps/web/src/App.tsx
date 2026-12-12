import { useEffect, useRef, useState } from "react";
import { AudioOptionsDialog } from "./components/AudioOptionsDialog.js";
import { ActivePlayback, EmptyPlayback, PlaybackRecoveryNotice } from "./components/HearAlongContent.js";
import { useHearAlong } from "./useHearAlong.js";
import { NextEpisodeDialog } from "./components/NextEpisodeDialog.js";
import { AppNavigation } from "./components/AppNavigation.js";
import type { AudioPreparationStatus, NextEpisodeBehavior } from "@hearalong/shared";
import type { CompanionPreference } from "./session/preferredCompanion.js";

export function App({ accountId, visible = true, onJoinedChange, onConnectionChange, nextEpisodePreference, companionPreference, canControl = true, canBrowse = canControl, noPlaybackGrant = false, onBrowse = () => undefined, onOpenSettings = () => undefined, preparationStatus, onRetryPreparation }: {
  accountId?: string | undefined;
  visible?: boolean;
  onJoinedChange?: (joined: boolean) => void;
  onConnectionChange?: (reconnecting: boolean) => void;
  nextEpisodePreference?: NextEpisodeBehavior;
  companionPreference?: CompanionPreference;
  canControl?: boolean;
  canBrowse?: boolean;
  noPlaybackGrant?: boolean;
  onBrowse?: () => void;
  onOpenSettings?: (tab?: "companion-audio") => void;
  preparationStatus?: AudioPreparationStatus | null;
  onRetryPreparation?: (id: string) => Promise<void>;
}) {
  const hearAlong = useHearAlong(canControl, accountId, nextEpisodePreference, visible, companionPreference);
  const [audioOptionsOpen, setAudioOptionsOpen] = useState(false);
  if (audioOptionsOpen && hearAlong.pendingNextEpisode) setAudioOptionsOpen(false);
  const audioOptionsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const playing = hearAlong.status.nowPlaying;
  useEffect(() => {
    onJoinedChange?.(hearAlong.joined);
    return () => onJoinedChange?.(false);
  }, [hearAlong.joined, onJoinedChange]);
  useEffect(() => {
    onConnectionChange?.(hearAlong.unconfirmed);
    return () => onConnectionChange?.(false);
  }, [hearAlong.unconfirmed, onConnectionChange]);

  return (
    <>
      {visible ? <main className="app-shell">
        <AppNavigation current="playback" canBrowse={canBrowse} onNavigate={(view) => { if (view === "browse") onBrowse(); }} onOpenSettings={onOpenSettings} settingsButtonRef={settingsButtonRef} preparationStatus={preparationStatus} onRetryPreparation={onRetryPreparation} />

        <div className="player-content" id="now-playing-content" role="region" aria-label="Now playing" tabIndex={-1}>
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true">{hearAlong.announcement}</p>
        {hearAlong.error && !audioOptionsOpen ? <div className="notice error" role="alert">{hearAlong.error}</div> : null}
        <PlaybackRecoveryNotice hearAlong={hearAlong} returnFocusRef={audioOptionsButtonRef} />
        {playing ? (
          <ActivePlayback
            hearAlong={hearAlong}
            playing={playing}
            onOpenAudioOptions={() => setAudioOptionsOpen(true)}
            audioOptionsButtonRef={audioOptionsButtonRef}
          />
        ) : <EmptyPlayback hearAlong={hearAlong} noPlaybackGrant={noPlaybackGrant} />}
        </div>
      </main> : null}

      {visible && audioOptionsOpen && !hearAlong.pendingNextEpisode ? (
        <AudioOptionsDialog
          hearAlong={hearAlong}
          onClose={() => { hearAlong.clearTrackError(); setAudioOptionsOpen(false); }}
          returnFocusRef={audioOptionsButtonRef}
        />
      ) : null}
      {hearAlong.pendingNextEpisode ? (
        <NextEpisodeDialog
          item={hearAlong.pendingNextEpisode}
          onContinue={hearAlong.continueToNextEpisode}
          onStop={hearAlong.stopAtEpisodeBoundary}
        />
      ) : null}
    </>
  );
}
