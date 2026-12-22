import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { focusLibraryTitle } from "./libraryTitles.js";

// Keep navigation state for this workspace only. Never retain a catalog or a grant.
export type BrowseWindow = {
  key: string;
  revision: string | undefined;
  count: number;
  expanded: Set<string>;
  anchor?: { kind: "item" | "series"; id: string };
};

export function createBrowseMemory(scope: string) {
  let search = "";
  let saved: BrowseWindow | undefined;
  return {
    scope,
    query: () => search,
    saveQuery: (value: string) => {
      search = value;
    },
    read: () => saved,
    remember: (next: BrowseWindow | undefined) => {
      saved = next;
    },
  };
}
export type BrowseMemory = ReturnType<typeof createBrowseMemory>;

export function useBrowseMemory(account: string | undefined, canBrowse: boolean): BrowseMemory {
  const scope = JSON.stringify([account, selectedMediaServer(), canBrowse]);
  return useMemo(() => createBrowseMemory(scope), [scope]);
}

export function useBrowseAnchor(
  results: RefObject<HTMLElement | null>,
  memory: BrowseMemory | undefined,
  { key, revision, count, ready }: Pick<BrowseWindow, "key" | "revision" | "count"> & { ready: boolean },
) {
  const restoring = useRef(true);
  useLayoutEffect(() => {
    const section = results.current;
    if (!section || !memory || !ready) return;
    const saved = memory.read();
    const current: BrowseWindow =
      saved?.key === key && saved.revision === revision
        ? { ...saved, count }
        : { key, revision, count, expanded: new Set() };
    memory.remember(current);
    const capture = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      const item = event.target.closest<HTMLElement>("[data-library-item-id]")?.dataset.libraryItemId;
      const series = event.target.closest<HTMLElement>("[data-series-id]")?.dataset.seriesId;
      if (item) current.anchor = { kind: "item", id: item };
      else if (series) current.anchor = { kind: "series", id: series };
      else delete current.anchor;
    };
    const toggle = (event: Event) => {
      const group = event.target;
      if (!(group instanceof HTMLDetailsElement) || !group.dataset.seriesId) return;
      if (group.open) current.expanded.add(group.dataset.seriesId);
      else current.expanded.delete(group.dataset.seriesId);
    };
    section.addEventListener("focusin", capture);
    section.addEventListener("toggle", toggle, true);
    if (restoring.current) {
      restoring.current = false;
      const groups = Array.from(section.querySelectorAll<HTMLDetailsElement>("[data-series-id]"));
      for (const group of groups) group.open = current.expanded.has(group.dataset.seriesId!);
      const anchor = current.anchor;
      if (anchor && (document.activeElement === document.body || document.activeElement?.id === "browse-title")) {
        if (anchor.kind === "item") focusLibraryTitle(section, anchor.id);
        else
          groups
            .find(group => group.dataset.seriesId === anchor.id)
            ?.querySelector("summary")
            ?.focus();
      }
    }
    return () => {
      section.removeEventListener("focusin", capture);
      section.removeEventListener("toggle", toggle, true);
    };
  }, [results, memory, key, revision, count, ready]);
}
