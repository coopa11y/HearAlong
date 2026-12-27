import { useEffect, useEffectEvent } from "react";

export function useScanPolling(active: boolean, listener: boolean, poll: (signal: AbortSignal) => Promise<void>) {
  const read = useEffectEvent(poll);
  useEffect(() => {
    if (!active) return;
    const request = new AbortController();
    let pending = false;
    async function run() {
      if (pending) return;
      pending = true;
      try {
        await read(request.signal);
      } finally {
        pending = false;
      }
    }
    const first = listener ? undefined : window.setTimeout(() => void run(), 250);
    const timer = window.setInterval(() => void run(), listener ? 5_000 : 1_500);
    return () => {
      request.abort();
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [active, listener]);
}
