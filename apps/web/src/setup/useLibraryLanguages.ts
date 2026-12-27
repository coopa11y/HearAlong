import { useEffect, useState } from "react";
import { libraryApi } from "../api/libraryApi.js";

const empty = { primary: [] as string[], companion: [] as string[] };

export function useLibraryLanguages(enabled: boolean) {
  const [languages, setLanguages] = useState(empty);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let inFlight = false;
    let timer: number | undefined;
    async function refresh() {
      if (controller.signal.aborted || document.hidden || inFlight) return;
      window.clearTimeout(timer);
      inFlight = true;
      let delay = 60_000;
      try {
        const options = await libraryApi.languageOptions(controller.signal);
        if (!controller.signal.aborted)
          setLanguages({
            primary: (options.primaryLanguages ?? []).map(option => option.value),
            companion: (options.companionLanguages ?? []).map(option => option.value),
          });
        if (options.scanning) delay = 10_000;
      } catch {
        // An empty or temporarily unavailable catalog must not block saving a preference.
      } finally {
        inFlight = false;
        if (!controller.signal.aborted) timer = window.setTimeout(() => void refresh(), delay);
      }
    }
    function onVisible() {
      if (!document.hidden) void refresh();
    }
    void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled]);
  return enabled ? languages : empty;
}
