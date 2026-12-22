import { useEffect, useRef, useState } from "react";
import type { SearchScheduleAction, SearchSchedulePage } from "@hearalong/shared";
import { searchApi } from "../api/searchApi.js";
import { SetupRequestError } from "../api/settingsRequest.js";

type Operation = "load" | "refresh" | "save" | SearchScheduleAction;
const pendingText = {
  load: "Loading search schedule…",
  refresh: "Refreshing search schedule…",
  save: "Saving scheduled searches…",
  pause: "Pausing searches…",
  resume: "Resuming searches…",
  run: "Requesting one run…",
};

export function useSearchSchedule() {
  const [page, setPage] = useState<SearchSchedulePage>();
  const [pending, setPending] = useState<Operation | null>("load");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const active = useRef(false);

  useEffect(() => {
    const abort = new AbortController();
    void searchApi
      .searchSchedule(abort.signal)
      .then(
        result => {
          if (!abort.signal.aborted) setPage(result);
        },
        () => {
          if (!abort.signal.aborted) setError("Could not load scheduled searches. Refresh the schedule to try again.");
        },
      )
      .finally(() => {
        if (!abort.signal.aborted) setPending(null);
      });
    return () => abort.abort();
  }, []);

  async function submit(
    operation: Exclude<Operation, "load">,
    send: () => Promise<SearchSchedulePage>,
    success: string,
  ) {
    if (pending || active.current || (needsRefresh && operation !== "refresh")) return;
    active.current = true;
    setPending(operation);
    setError(null);
    setNotice("");
    try {
      const result = await send();
      setPage(result);
      setNeedsRefresh(false);
      setNotice(success);
      return result;
    } catch (reason) {
      // The controller may already have acted when an acknowledgement is lost.
      setNeedsRefresh(true);
      const message =
        reason instanceof SetupRequestError
          ? reason.message
          : operation === "refresh"
            ? "Could not refresh the search schedule."
            : "Could not confirm the change.";
      setError(message + " Refresh the schedule before trying again.");
    } finally {
      active.current = false;
      setPending(null);
    }
  }

  function refresh() {
    return submit("refresh", () => searchApi.searchSchedule(), "Search schedule refreshed.");
  }

  return {
    page,
    pending,
    needsRefresh,
    error,
    submit,
    refresh,
    clearNotice: () => setNotice(""),
    notice: pending ? pendingText[pending] : notice,
  };
}
