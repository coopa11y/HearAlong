import { useCallback, useEffect, useRef, useState } from "react";
import type { ArrConnectionUpdate } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { initialConnectionState, reconcileConnectionStatus, type ConnectionState } from "./arrConnectionState.js";

type Operation = "save" | "refresh" | "cancel";
const errorText = (failure: unknown, fallback: string) => (failure instanceof Error ? failure.message : fallback);

export function useArrConnectionTransaction() {
  const [state, setState] = useState<ConnectionState>(initialConnectionState);
  const [operation, setOperation] = useState<Operation>();
  const [feedback, setFeedback] = useState("");
  const foreground = useRef<Operation>(undefined);
  const reading = useRef<AbortController>(null);

  const readStatus = useCallback(async () => {
    reading.current?.abort();
    const request = new AbortController();
    reading.current = request;
    try {
      const result = await setupApi.arrConnections(request.signal);
      if (!Array.isArray(result?.connections)) throw new Error("Incomplete controller connections.");
      if (request.signal.aborted) return;
      setState(current => reconcileConnectionStatus(current, result));
      return result;
    } catch (reason) {
      if (!request.signal.aborted) throw reason;
    } finally {
      if (reading.current === request) reading.current = null;
    }
  }, []);

  useEffect(() => {
    void readStatus().catch(() => setState(current => ({ ...current, settings: null })));
    return () => reading.current?.abort();
  }, [readStatus]);

  const revision = state.pending?.revision;
  useEffect(() => {
    if (!revision) return;
    let active = true,
      count = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      if (!foreground.current) {
        await readStatus().catch(() => undefined);
        count++;
      }
      if (!active) return;
      if (count < 45) timer = setTimeout(() => void poll(), 3000);
      else
        setState(current =>
          current.pending?.revision === revision
            ? {
                ...current,
                notice: "Connection verification is still pending. Refresh connection status to check again.",
              }
            : current,
        );
    }
    timer = setTimeout(() => void poll(), 2000);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [readStatus, revision]);

  function begin(next: Operation) {
    if (foreground.current) return false;
    foreground.current = next;
    reading.current?.abort();
    setOperation(next);
    return true;
  }
  function finish() {
    foreground.current = undefined;
    setOperation(undefined);
  }

  async function save(update: ArrConnectionUpdate, editor: { id: number; removing: boolean }) {
    if (state.pending || !state.settings?.editable || !begin("save")) return false;
    setState(current => ({ ...current, notice: "", error: "" }));
    try {
      const { revision } = await setupApi.saveArrConnections(update);
      setState(current => ({
        ...current,
        pending: { revision, stage: "staged", editor },
        notice: editor.removing
          ? "Connection removal queued for verification."
          : "Arr connections queued for verification. No searches were started.",
      }));
      return true;
    } catch (failure) {
      if (editor.removing) throw failure;
      setState(current => ({ ...current, error: errorText(failure, "Could not save the Arr connection request.") }));
      return false;
    } finally {
      finish();
    }
  }

  async function refresh() {
    if (!begin("refresh")) return;
    setFeedback("Refreshing connection status…");
    try {
      const result = await readStatus();
      if (!result) return;
      const detail = result.pendingRevision
        ? "Verification is still pending."
        : result.editable
          ? "The Arr controller is online."
          : "The Arr controller is offline or editing is not configured.";
      setFeedback(`Connection status refreshed. ${detail}`);
    } catch {
      setFeedback("Could not refresh connection status. Try again.");
    } finally {
      finish();
    }
  }

  async function cancel() {
    if (!revision || state.pending?.stage !== "staged" || !begin("cancel")) return;
    setState(current => ({ ...current, error: "" }));
    try {
      await setupApi.cancelArrConnections(revision);
      await readStatus();
    } catch (failure) {
      setState(current => ({ ...current, error: errorText(failure, "Could not cancel the edit.") }));
    } finally {
      finish();
    }
  }

  return {
    ...state,
    operation,
    feedback,
    save,
    refresh,
    cancel,
    clearMessages: () => setState(current => ({ ...current, notice: "", error: "" })),
  };
}
