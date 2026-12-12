import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityNotification } from "@hearalong/shared";
import { hearAlongFetch } from "../api/request.js";

export function useNotifications(enabled: boolean) {
  const [items, setItems] = useState<ActivityNotification[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  const revision = useRef(0);
  const pending = useRef(false);
  const refresh = useCallback(async (signal?: AbortSignal) => {
    if (!enabled || pending.current) return;
    pending.current = true;
    const requestRevision = revision.current;
    try {
      const response = await hearAlongFetch("/api/activity/notifications", { cache: "no-store", ...(signal ? { signal } : {}) });
      if (!response.ok) throw new Error("Notifications are unavailable.");
      const next = await response.json() as ActivityNotification[];
      if (!signal?.aborted && requestRevision === revision.current) { setItems(next); setState("ready"); }
    } catch {
      if (!signal?.aborted && requestRevision === revision.current) setState("unavailable");
    } finally { pending.current = false; }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    void refresh(abort.signal);
    const timer = window.setInterval(() => void refresh(abort.signal), 45_000);
    return () => { abort.abort(); window.clearInterval(timer); };
  }, [enabled, refresh]);

  async function acknowledge(id: string) {
    const response = await hearAlongFetch(`/api/activity/notifications/${encodeURIComponent(id)}/acknowledge`, { method: "POST" });
    if (!response.ok && response.status !== 404) throw new Error("Could not acknowledge this notification.");
    revision.current++;
    setItems(current => current.filter(item => item.id !== id));
  }
  return { items: enabled ? items : [], state, refresh, acknowledge };
}
