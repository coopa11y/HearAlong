import { useEffect, useRef, useState } from "react";
import type { LibraryScanStatus } from "@hearalong/shared";
import { libraryApi } from "../api/libraryApi.js";

export function refreshAdvice(status: LibraryScanStatus) {
  if (status.failureLimit === "items") return "Reduce the library to 100,000 items or fewer, then refresh.";
  if (status.failureLimit === "bytes") return "Reduce the library metadata to 96 MiB or less, then refresh.";
  return "Try again.";
}

function waitForPoll(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => {
      window.clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = window.setTimeout(done, milliseconds);
    signal.addEventListener("abort", done, { once: true });
  });
}

export function useLibraryRefresh(server?: string, name?: string) {
  const [phase, setPhase] = useState<"idle" | "starting" | "running">("idle");
  const [message, setMessage] = useState("");
  const current = useRef<AbortController | null>(null);
  const target = name ? ` for ${name}` : "";

  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [server],
  );

  async function start(): Promise<LibraryScanStatus | undefined> {
    if (current.current) return;
    const request = new AbortController();
    const { signal } = request;
    current.current = request;
    setPhase("starting");
    setMessage(`Starting library refresh${target}…`);
    let accepted = false;
    try {
      await libraryApi.refresh(server, signal);
      if (signal.aborted) return;
      accepted = true;
      setPhase("running");
      setMessage(`Library refresh started${target}.`);
      let interval = 500;
      while (!signal.aborted) {
        await waitForPoll(interval, signal);
        if (signal.aborted) return;
        const status = await libraryApi.scanStatus(signal, server);
        if (signal.aborted) return;
        if (!status.scanning) {
          setMessage(
            status.lastFailureAt
              ? `Library refresh failed${target}. ${refreshAdvice(status)}`
              : status.lastScanAt
                ? `Library refresh completed${target}.`
                : "Library refresh stopped without a recorded result.",
          );
          return status;
        }
        interval = 3000;
      }
    } catch (error) {
      if (!signal.aborted)
        setMessage(
          accepted
            ? `Could not check whether the library refresh finished${target}.`
            : error instanceof Error
              ? error.message
              : `Could not start the library refresh${target}.`,
        );
    } finally {
      if (current.current === request) {
        current.current = null;
        setPhase("idle");
      }
    }
  }

  return { phase, message, start };
}
