import { useId, useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react";
import type { LibraryItem } from "@hearalong/shared";
import { connectSuggestions } from "../search/suggestions.js";
import "../search/suggestions.css";
import { episodeLabel } from "./libraryTitles.js";

export function BrowseSearch({
  searchRef,
  value,
  items,
  edit,
  jumpToTitle,
  submit,
  children,
}: {
  searchRef: RefObject<HTMLInputElement | null>;
  value: string;
  items: readonly LibraryItem[];
  edit: (value: string) => void;
  submit: () => void;
  jumpToTitle: (id: string) => void;
  children: ReactNode;
}) {
  const popupId = useId();
  const popup = useRef<HTMLUListElement>(null);
  const controller = useRef<ReturnType<typeof connectSuggestions>>(null);
  const options = useMemo(
    () =>
      value.trim()
        ? items.slice(0, 5).map(item => ({
            value: item.id,
            label: item.title,
            detail:
              item.mediaType === "movie" ? "Movie" : [item.seriesName, episodeLabel(item)].filter(Boolean).join(" · "),
          }))
        : [],
    [items, value],
  );

  useLayoutEffect(() => {
    if (!searchRef.current || !popup.current) return;
    const connected = connectSuggestions(searchRef.current, popup.current, jumpToTitle);
    controller.current = connected;
    return () => {
      connected.dispose();
      controller.current = null;
    };
  }, [searchRef, jumpToTitle]);
  useLayoutEffect(() => {
    controller.current?.replaceOptions(options);
  }, [options, jumpToTitle, searchRef]);

  return (
    <div className="library-search-group">
      <div className="suggestion-anchor">
        <label className="library-search">
          <span className="sr-only">Search library</span>
          <input
            ref={searchRef}
            type="search"
            autoComplete="off"
            placeholder="Search"
            value={value}
            onKeyDown={event => {
              if (event.key !== "Enter" || event.defaultPrevented || event.nativeEvent.isComposing) return;
              event.preventDefault();
              submit();
            }}
            onChange={event => edit(event.target.value)}
          />
        </label>
        <ul
          id={popupId}
          ref={popup}
          className="search-suggestions"
          role="listbox"
          aria-label="Library suggestions"
          hidden
        />
      </div>
      {children}
    </div>
  );
}
