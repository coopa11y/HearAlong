export function ListeningIndicator({ joined, reconnecting, onNowPlaying }: {
  joined: boolean | undefined;
  reconnecting: boolean | undefined;
  onNowPlaying: (() => void) | undefined;
}) {
  if (!joined) return null;
  return <div className="listening-indicator">
    <p role="status">{reconnecting ? "Reconnecting to TV" : "Listening on this device"}</p>
    <button className="setup-secondary" type="button" onClick={onNowPlaying}>Return to Now Playing</button>
  </div>;
}
