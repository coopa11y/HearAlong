import type { SessionStatus } from "@hearalong/shared";

export function playbackKey(status: SessionStatus): string {
  return JSON.stringify([status.provider, status.sessionId, status.nowPlaying?.id, status.playbackTarget]);
}

export function samePlaybackTarget(current: SessionStatus | null, target: SessionStatus): boolean {
  return Boolean(target.sessionId && target.nowPlaying && current && playbackKey(current) === playbackKey(target));
}

/** Only the selected headphone source is pinned. Another track can be added
 * or replaced without interrupting the current listener. */
export function headphoneSourceIssue(joined: SessionStatus | null, next: SessionStatus, index: number | null) {
  if (index === null || !samePlaybackTarget(joined, next)) return null;
  const active = next.companionAudio.streams.find(track => track.index === index);
  if (!active) return "The selected headphone track is no longer available. Choose another track and join again.";
  const previous = joined?.companionAudio.streams.find(track => track.index === index);
  return previous?.generation === active.generation
    ? null
    : "The headphone audio file changed. Check Audio options and join again.";
}

export async function waitForPlaybackState(
  target: SessionStatus,
  expected: boolean | ((status: SessionStatus) => boolean),
  fetchStatus: () => Promise<SessionStatus | null>,
  active: () => boolean,
  delay = () => new Promise<void>(resolve => window.setTimeout(resolve, 250)),
): Promise<SessionStatus | null> {
  for (let attempt = 0; attempt < 12 && active(); attempt += 1) {
    const next = await fetchStatus();
    if (!active() || (next !== null && !samePlaybackTarget(next, target))) return null;
    if (next && (typeof expected === "boolean" ? next.nowPlaying?.paused === expected : expected(next))) return next;
    if (attempt < 11) await delay();
  }
  return null;
}
