import { useContext } from "react";
import { ListeningContext, listeningLabels } from "./listeningState.js";
import { RouteLink } from "./RouteLink.js";

export function ListeningIndicator() {
  const { state, onNowPlaying } = useContext(ListeningContext);
  if (state === "idle") return null;
  return (
    <div className="listening-indicator">
      <p role="status">{listeningLabels[state]}</p>
      <RouteLink route={{ view: "playback" }} onNavigate={onNowPlaying}>
        Return to Now Playing
      </RouteLink>
    </div>
  );
}
