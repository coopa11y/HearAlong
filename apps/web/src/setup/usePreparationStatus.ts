import { useEffect, useRef, useState } from "react";
import type { AudioPreparationStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";

export function usePreparationStatus(enabled: boolean) {
  const [status, setStatus] = useState<AudioPreparationStatus | null>(null);
  const revision = useRef(0);
  const tracked = useRef(new Map<string, string>());
  const [fastPoll, setFastPoll] = useState(0);
  const retrying = fastPoll > 0;

  useEffect(() => {
    if (!enabled) {
      setStatus(null);
      return;
    }
    let active = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      const requestedAt = revision.current;
      const checks = [...tracked.current];
      try {
        const [next, outcomes] = await Promise.all([
          setupApi.audioPreparationStatus(),
          Promise.all(
            checks.map(
              async ([id, retry]) =>
                [
                  id,
                  (
                    await setupApi
                      .audioPreparationRetryOutcome(retry)
                      .catch(() => ({ outcome: "unavailable" as const }))
                  ).outcome,
                ] as const,
            ),
          ),
        ]);
        if (active && requestedAt === revision.current) {
          setStatus(current => ({
            ...next,
            issues: next.available ? next.issues : (current?.issues ?? []),
            retryOutcomes: Object.fromEntries(
              Object.entries({ ...current?.retryOutcomes, ...Object.fromEntries(outcomes) }).slice(-32),
            ),
          }));
          for (const [id, outcome] of outcomes) {
            if (outcome !== "queued" && outcome !== "unavailable") tracked.current.delete(id);
          }
          if (retrying) setFastPoll(current => (tracked.current.size ? Math.max(0, current - 1) : 0));
        }
      } catch {
        if (active && requestedAt === revision.current) {
          setStatus(current =>
            current
              ? {
                  ...current,
                  available: false,
                  message: "Waiting for worker status.",
                  retryOutcomes: {
                    ...current.retryOutcomes,
                    ...Object.fromEntries(checks.map(([id]) => [id, "unavailable" as const])),
                  },
                }
              : current,
          );
          if (retrying) setFastPoll(current => Math.max(0, current - 1));
        }
      } finally {
        pending = false;
      }
    };
    if (!retrying) void refresh();
    const timer = window.setInterval(() => void refresh(), retrying ? 3_000 : 60_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [enabled, retrying]);

  async function retry(id: string) {
    if (!tracked.current.has(id) && tracked.current.size >= 12)
      throw new Error("Wait for a queued retry before starting another.");
    const result = await setupApi.retryAudioPreparation(id);
    tracked.current.set(id, result.revision);
    revision.current++;
    setStatus(current =>
      current
        ? {
            ...current,
            retryOutcomes: { ...current.retryOutcomes, [id]: "queued" },
            issues: (current.issues ?? []).map(item => (item.id === id ? { ...item, actionPending: true } : item)),
          }
        : current,
    );
    setFastPoll(20);
  }

  return { preparationStatus: enabled ? status : null, retryPreparation: retry };
}
