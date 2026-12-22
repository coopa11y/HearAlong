import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityNotification } from "@hearalong/shared";
import { hearAlongFetch } from "../api/request.js";

export function useNotifications(enabled: boolean) {
  const [items, setItems] = useState<ActivityNotification[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "unavailable">("loading");
  const pending = useRef<{ controller: AbortController; dismissed: Set<string> } | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!enabled || pending.current) return;
    const read = { controller: new AbortController(), dismissed: new Set<string>() };
    pending.current = read;
    try {
      const response = await hearAlongFetch("/api/activity/notifications", {
        cache: "no-store",
        signal: read.controller.signal,
      });
      if (!response.ok) throw new Error("Notifications are unavailable.");
      const next = (await response.json()) as ActivityNotification[];
      if (pending.current !== read) return;
      // A slow read may contain an already dismissed item as well as brand-new issues.
      setItems(next.filter(item => !read.dismissed.has(item.id)));
      setState("ready");
    } catch {
      if (pending.current === read) setState("unavailable");
    } finally {
      if (pending.current === read) pending.current = null;
    }
  }, [enabled]);
  useEffect(() => {
    if (!enabled) return;
    const session = ++generation.current;
    void refresh();
    const timer = window.setInterval(() => void refresh(), 45_000);
    return () => {
      generation.current = session + 1;
      pending.current?.controller.abort();
      pending.current = null;
      window.clearInterval(timer);
    };
  }, [enabled, refresh]);

  async function acknowledge(id: string) {
    if (!enabled) throw new Error("Notifications are unavailable.");
    const session = generation.current;
    const response = await hearAlongFetch(`/api/activity/notifications/${encodeURIComponent(id)}/acknowledge`, {
      method: "POST",
    });
    if (!response.ok && response.status !== 404) throw new Error("Could not acknowledge this notification.");
    if (session !== generation.current) return false;
    pending.current?.dismissed.add(id);
    setItems(current => current.filter(item => item.id !== id));
    return response.status !== 404;
  }
  return { items: enabled ? items : [], state, refresh, acknowledge };
}
