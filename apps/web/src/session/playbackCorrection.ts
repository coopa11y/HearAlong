// Provider time, not the local timing object, is the ground truth.
export const SYNC_TOLERANCE_MS = 160;
export const SEEK_THRESHOLD_SECONDS = 1;
const CLOCK_JITTER_SECONDS = 0.15;

export function playbackCorrection(
  target: number,
  phone: number,
  localClock: number,
  paused: boolean,
  offsetChanged: boolean,
) {
  const driftMs = Math.round((phone - target) * 1000);
  const seek =
    (offsetChanged && phone !== target) ||
    Math.abs(phone - target) >= SEEK_THRESHOLD_SECONDS ||
    (paused && Math.abs(driftMs) > SYNC_TOLERANCE_MS);
  return {
    driftMs,
    seek,
    reanchor: seek || paused || offsetChanged || Math.abs(target - localClock) >= CLOCK_JITTER_SECONDS,
  };
}
