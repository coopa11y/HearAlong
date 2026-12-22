import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { actions } from "../messages.js";
import type { Route } from "../setup/settingsNavigation.js";
import { ListeningContext } from "./listeningState.js";
import { WorkingLabel } from "./PendingButton.js";
import { WorkspaceNavigation } from "./workspaceNavigation.js";

function ReturnToPlayer() {
  const workspace = useContext(WorkspaceNavigation);
  const { onNowPlaying } = useContext(ListeningContext);
  return workspace ? (
    <button type="button" onClick={onNowPlaying}>
      Return to Now Playing
    </button>
  ) : null;
}

export function LoadingPage({ view }: { view: Route["view"] }) {
  const name = view === "settings" ? "Settings" : actions[view];
  const message = `Loading ${name}…`;
  const [announce, setAnnounce] = useState(false);
  useEffect(() => {
    // Let the live region mount first and skip speech for quick transitions.
    const timer = window.setTimeout(() => setAnnounce(true), 400);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <main className="startup-state">
      <p aria-hidden="true">
        <WorkingLabel>{message}</WorkingLabel>
      </p>
      <span className="sr-only" role="status">
        {announce ? message : ""}
      </span>
      <ReturnToPlayer />
    </main>
  );
}

export function UnavailablePage() {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);
  return (
    <main className="startup-state">
      <h1 ref={heading} tabIndex={-1}>
        This page couldn’t load
      </h1>
      <p>Check your connection or reload to get the latest version. Reloading stops headphone audio.</p>
      <div className="startup-actions">
        <ReturnToPlayer />
        <button type="button" onClick={() => window.location.reload()}>
          Reload HearAlong
        </button>
      </div>
    </main>
  );
}

// This effect commits only once the requested page is present, even on a cold navigation.
export function PageFocus({ restore }: { restore: () => void }) {
  useLayoutEffect(restore, [restore]);
  return null;
}
