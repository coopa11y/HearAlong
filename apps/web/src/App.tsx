import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AudioOptionsDialog } from "./components/AudioOptionsDialog.js";
import { ActivePlayback, EmptyPlayback, PlaybackRecoveryNotice } from "./components/HearAlongContent.js";
import { useHearAlong } from "./useHearAlong.js";
import { NextEpisodeDialog } from "./components/NextEpisodeDialog.js";
import { AppNavigation } from "./components/AppNavigation.js";
import type { ListeningState } from "./components/listeningState.js";
import type { AudioPreparationStatus, NextEpisodeBehavior } from "@hearalong/shared";
import type { CompanionPreference } from "./session/preferredCompanion.js";

export function App({
  accountId,
  visible = true,
  onListeningChange,
  nextEpisodePreference,
  companionPreference,
  canControl = true,
  canBrowse = canControl,
  noPlaybackGrant = false,
  onBrowse = () => undefined,
  onOpenSettings = () => undefined,
  preparationStatus,
  onRetryPreparation,
}: {
  accountId?: string | undefined;
  visible?: boolean;
  onListeningChange?: (state: ListeningState) => void;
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
  const playing = hearAlong.status.nowPlaying;
  const playbackFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const previous = playbackFocus.current;
    if (!previous || previous.isConnected) return;
    playbackFocus.current = null;
    if (visible && !audioOptionsOpen && document.activeElement === document.body) {
      document.querySelector<HTMLElement>("#now-playing-content [data-product-view-title]")?.focus();
    }
  }, [visible, audioOptionsOpen, playing, hearAlong.listeningState, hearAlong.status.companionAudio.available]);
  useEffect(() => {
    onListeningChange?.(hearAlong.listeningState);
  }, [hearAlong.listeningState, onListeningChange]);
  useEffect(() => () => onListeningChange?.("idle"), [onListeningChange]);

  return (
    <>
      {visible ? (
        <main className="app-shell">
          <AppNavigation
            current="playback"
            canBrowse={canBrowse}
            onNavigate={view => {
              if (view === "browse") onBrowse();
            }}
            onOpenSettings={onOpenSettings}
            preparationStatus={preparationStatus}
            onRetryPreparation={onRetryPreparation}
          />

          <div
            className="player-content"
            id="now-playing-content"
            role="region"
            aria-label="Now playing"
            tabIndex={-1}
            onFocusCapture={event => {
              playbackFocus.current = event.target;
            }}
            onBlurCapture={event => {
              if (event.relatedTarget) playbackFocus.current = null;
            }}
          >
            <p className="sr-only" role="status" aria-atomic="true">
              {audioOptionsOpen ? "" : hearAlong.announcement}
            </p>
            {hearAlong.error && !audioOptionsOpen ? (
              <div className="notice error" role="alert">
                {hearAlong.error}
              </div>
            ) : null}
            <PlaybackRecoveryNotice hearAlong={hearAlong} returnFocusRef={audioOptionsButtonRef} />
            {playing ? (
              <ActivePlayback
                hearAlong={hearAlong}
                playing={playing}
                onOpenAudioOptions={() => setAudioOptionsOpen(true)}
                audioOptionsButtonRef={audioOptionsButtonRef}
              />
            ) : (
              <>
                <EmptyPlayback hearAlong={hearAlong} noPlaybackGrant={noPlaybackGrant} />
                {hearAlong.status.availableSessions.length > 0 ? (
                  <button
                    ref={audioOptionsButtonRef}
                    className="secondary-action"
                    type="button"
                    onClick={() => setAudioOptionsOpen(true)}
                  >
                    Audio options…
                  </button>
                ) : null}
              </>
            )}
          </div>
        </main>
      ) : null}

      {visible && audioOptionsOpen && !hearAlong.pendingNextEpisode ? (
        <AudioOptionsDialog
          hearAlong={hearAlong}
          onClose={() => {
            hearAlong.clearTrackError();
            setAudioOptionsOpen(false);
          }}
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
