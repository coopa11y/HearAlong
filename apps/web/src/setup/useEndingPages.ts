import { useEffect, useState } from "react";
import type { EndingRuleSettingsState } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";

type Request = { filter: string; offset: number; action: "filter" | "next" | "previous" | "reload" };

export function useEndingPages() {
  const [query, setQuery] = useState<Request>({ filter: "", offset: 0, action: "reload" });
  const [loaded, setLoaded] = useState<Request>();
  const [settings, setSettings] = useState<EndingRuleSettingsState | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const search = () => {
      void setupApi
        .endingRules(query.filter, query.offset, signal)
        .then(result => {
          if (signal.aborted) return;
          setSettings(result);
          setLoaded(query);
          setSelectedId(result.titles[0]?.id ?? "");
        })
        .catch(() => {
          if (!signal.aborted) setFailed(true);
        });
    };
    const timer = query.action === "filter" ? window.setTimeout(search, 250) : undefined;
    if (timer === undefined) search();
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);
  const request = (next: Request) => {
    setFailed(false);
    setQuery(next);
  };
  return {
    settings,
    setSettings,
    selectedId,
    setSelectedId,
    query,
    loaded,
    failed,
    request,
    stale: loaded !== query,
    retry: () => request({ ...query, action: "reload" }),
  };
}
