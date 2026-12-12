import { useCallback, useEffect, useRef, useState } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { clearBrowseUrl } from "../library/browseUrl.js";

export function useSetupStatus() {
  const [status, commitStatus] = useState<SetupStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const identity = useRef<string | undefined>(undefined);
  const setStatus = useCallback((next: SetupStatus | null) => {
    const accountId = next?.account?.id;
    if (!next || next.locked || next.account?.role === "listener" || (identity.current && accountId !== identity.current)) clearBrowseUrl();
    identity.current = accountId;
    commitStatus(next);
  }, []);
  const statusRequest = useRef(0);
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
    return () => { statusRequest.current += 1; };
  }, [refreshStatus]);
  return { status, setStatus, error, refreshStatus };
}
