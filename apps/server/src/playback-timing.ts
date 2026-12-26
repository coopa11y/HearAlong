import type { EmbySession } from "./emby.js";
import { PlaybackDenied } from "./playback-denied.js";

// Match the listener's continuity window. Use the server's monotonic clock,
// never a receiver wall clock or the time an edition lookup finished.
const sampleLifetimeMs = 4_000;

export type TimedSession = EmbySession & {
  sampledAt: number;
  PlayState: { PositionTicks: number; IsPaused: boolean };
};

export function freshSample(sampledAt: number | undefined, now: number): sampledAt is number {
  return typeof sampledAt === "number" && sampledAt >= 0 && sampledAt <= now && now - sampledAt < sampleLifetimeMs;
}

export function timedSession(session: EmbySession): session is TimedSession {
  const state = session.PlayState;
  return (
    typeof state?.IsPaused === "boolean" &&
    typeof state.PositionTicks === "number" &&
    Number.isSafeInteger(state.PositionTicks) &&
    state.PositionTicks >= 0 &&
    freshSample(session.sampledAt, performance.now())
  );
}

export function timingUnavailable(): PlaybackDenied {
  return new PlaybackDenied(
    503,
    "Waiting for the player to report its current position and pause state. Try again shortly.",
  );
}
