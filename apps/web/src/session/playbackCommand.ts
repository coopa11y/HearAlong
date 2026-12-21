import type { SessionStatus } from "@hearalong/shared";

export function samePlaybackTarget(current: SessionStatus | null, target: SessionStatus): boolean {
  return Boolean(target.sessionId && target.nowPlaying && current?.sessionId === target.sessionId
    && current.nowPlaying?.id === target.nowPlaying.id);
}

export async function waitForPlaybackState(
  target: SessionStatus,
  expected: boolean | ((status: SessionStatus) => boolean),
  fetchStatus: () => Promise<SessionStatus | null>,
  active: () => boolean,
  delay = () => new Promise<void>((resolve) => window.setTimeout(resolve, 250)),
): Promise<SessionStatus | null> {
  for (let attempt = 0; attempt < 12 && active(); attempt += 1) {
    const next = await fetchStatus();
    if (!active() || (next !== null && !samePlaybackTarget(next, target))) return null;
    if (next && (typeof expected === "boolean" ? next.nowPlaying?.paused === expected : expected(next))) return next;
    if (attempt < 11) await delay();
  }
  return null;
}
