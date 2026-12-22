import { useCallback, useEffect, useRef, useState } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { setupApi } from "../api/setupApi.js";
import { clearBrowseUrl } from "../library/browseUrl.js";

export function useSetupStatus() {
  const [{ status, generation }, commit] = useState<{ status: SetupStatus | null; generation: number }>({
    status: null,
    generation: 0,
  });
  const server = selectedMediaServer();
  const statusRequest = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const identity = useRef<string | undefined>(undefined);
  const setStatus = useCallback((next: SetupStatus | null) => {
    const accountId = next?.account?.id;
    if (
      !next ||
      next.locked ||
      next.account?.role === "listener" ||
      (identity.current && accountId !== identity.current)
    )
      clearBrowseUrl();
    identity.current = accountId;
    statusRequest.current += 1;
    commit(previous => ({
      status: next,
      generation:
        !next || next.locked || previous.status?.account?.id !== accountId
          ? previous.generation + 1
          : previous.generation,
    }));
  }, []);

  // Each account edit owns only the fields it submitted. Never restore a previous session,
  // even after the same user has signed in again and selected the same server.
  function updateAccount(change: (current: SetupStatus) => SetupStatus) {
    if (selectedMediaServer() !== server) return;
    commit(current =>
      current.generation === generation && current.status?.account && !current.status.locked
        ? { ...current, status: change(current.status) }
        : current,
    );
  }
  const refreshStatus = useCallback(async () => {
    const request = ++statusRequest.current;
    setError(null);
    try {
      const next = await setupApi.status();
      if (request === statusRequest.current) setStatus(next);
    } catch (reason) {
      if (request === statusRequest.current) {
        setError(reason instanceof Error ? reason.message : "HearAlong could not load its configuration.");
      }
    }
  }, [setStatus]);

  useEffect(() => {
    void refreshStatus();
    return () => {
      statusRequest.current += 1;
    };
  }, [refreshStatus]);
  // Check only until the background publication catches up. Never replace a newer
  // workspace or a sibling form's response with this asynchronous status read.
  useEffect(() => {
    if (!status?.workerPolicyPending || status.locked || status.account?.role === "listener") return;
    const pending: SetupStatus = status;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    async function checkPolicy() {
      try {
        const next = await setupApi.status();
        if (cancelled || server !== selectedMediaServer()) return;
        if (!next.locked && next.account?.id === pending.account?.id && next.workerPolicyPending === false) {
          commit(current => {
            if (!current.status || current.status !== pending) return current;
            return { ...current, status: { ...current.status, workerPolicyPending: false } };
          });
          return;
        }
      } catch {
        /* Keep the pending warning and retry on the next worker cycle. */
      }
      if (!cancelled) timer = setTimeout(() => void checkPolicy(), 60_000);
    }
    timer = setTimeout(() => void checkPolicy(), 60_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [status, server]);
  return { status, setStatus, updateAccount, error, refreshStatus };
}
