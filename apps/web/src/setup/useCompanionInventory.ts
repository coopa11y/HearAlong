import { useEffect, useRef, useState } from "react";
import type { InventoryMode, InventoryOptions, InventoryPage } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import type { InventoryAction } from "./CompanionInventoryFindings.js";

const initialOptions = { ongoing: false, backfill: false };

export function useCompanionInventory() {
  const [page, setPage] = useState<InventoryPage | null>(null);
  const [options, setOptions] = useState<InventoryOptions>(initialOptions);
  const [savedOptions, setSavedOptions] = useState<InventoryOptions>(initialOptions);
  const [mode, setMode] = useState<InventoryMode>("backfill");
  const [cursors, setCursors] = useState([""]);
  const [loading, setLoading] = useState<InventoryAction>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [findingsOpen, setFindingsOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const requestId = useRef(0);

  useEffect(() => {
    let active = true;
    void setupApi
      .companionInventory()
      .then(result => {
        if (!active) return;
        setPage(result);
        setMode(result.mode ?? "backfill");
        setOptions(result.options);
        setSavedOptions(result.options);
      })
      .catch(() => {
        if (active)
          setError(
            "Could not read inventory. Retry below. If it still fails, check the Arr controller’s policy and inventory storage.",
          );
      });
    return () => {
      active = false;
    };
  }, [attempt]);

  async function load(action: InventoryAction, nextMode = mode) {
    if (loading) return;
    const pages =
      action === "mode"
        ? [""]
        : action === "previous"
          ? cursors.slice(0, -1)
          : action === "next" && page?.next
            ? [...cursors, page.next]
            : cursors;
    const id = ++requestId.current;
    setLoading(action);
    setError("");
    setNotice(action === "refresh" ? "Refreshing inventory findings…" : "Loading inventory findings…");
    try {
      const result = await setupApi.companionInventory(nextMode, pages.at(-1));
      if (id !== requestId.current) return;
      if (!result.configured || (!result.available && page?.available)) {
        setNotice("");
        setError(
          "The controller’s inventory is unavailable. These are the last results. Check the Arr controller and refresh findings before searching.",
        );
        return;
      }
      setPage(result);
      setMode(nextMode);
      setCursors(pages);
      const count = result.findings.length;
      const shows = `Showing ${count} ${count === 1 ? "finding" : "findings"}.`;
      setNotice(
        result.available
          ? `${action === "refresh" ? "Inventory findings refreshed. " : ""}Page ${pages.length}. ${shows}`
          : "The controller has not reported inventory yet. Refresh findings after the next scan.",
      );
    } catch {
      if (id === requestId.current) {
        setNotice("");
        setError(
          `Could not load ${nextMode === "ongoing" ? "Monitor ongoing" : "Backfill"} page ${pages.length}. Your current page is unchanged. Check the Arr controller and refresh findings.`,
        );
      }
    } finally {
      if (id === requestId.current) setLoading(undefined);
    }
  }

  async function save() {
    if (saving) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const saved = await setupApi.saveCompanionInventory(options);
      setOptions(saved);
      setSavedOptions(saved);
      setNotice("Inventory options saved. No searches were started.");
    } catch {
      setError(
        "Inventory options were not saved. Your edits are still here. Check that HearAlong can write to the shared inventory policy folder, then save again.",
      );
    } finally {
      setSaving(false);
    }
  }

  function clearFeedback() {
    setNotice("");
    setError("");
  }

  function closeFindings() {
    requestId.current++;
    setLoading(undefined);
    setNotice("");
    setFindingsOpen(false);
  }

  function retry() {
    setError("");
    setAttempt(n => n + 1);
  }

  return {
    page,
    mode,
    pageNumber: cursors.length,
    options,
    savedOptions,
    setOptions,
    loading,
    saving,
    notice,
    error,
    findingsOpen,
    openFindings: () => setFindingsOpen(true),
    closeFindings,
    clearFeedback,
    load,
    save,
    retry,
  };
}
