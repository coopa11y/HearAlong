import type { useEndingPages } from "./useEndingPages.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

const pageSize = 25;

export function EndingTitleSearch({ pages }: { pages: ReturnType<typeof useEndingPages> }) {
  const { settings, query, request, stale, failed, loaded } = pages;
  if (!settings || !loaded) return null;
  const count = settings.titles.length;
  const pending = stale && !failed;
  return (
    <>
      <label className="setup-field">
        <span>Search prepared titles</span>
        <input
          type="search"
          maxLength={100}
          value={query.filter}
          onChange={event => request({ filter: event.target.value, offset: 0, action: "filter" })}
        />
      </label>
      {settings.indexUnavailable ? (
        <p className="field-hint">
          The prepared title list is incomplete. Check the worker’s state volume and try again after the next scan.
          Saved rules and review items are still available.
        </p>
      ) : null}
      <p role="status">
        {failed ? null : pending ? (
          <WorkingLabel>Finding titles…</WorkingLabel>
        ) : count ? (
          `Page ${loaded.offset / pageSize + 1}. ${count} ${count === 1 ? "title" : "titles"} on this page.`
        ) : loaded.offset ? (
          "This page is empty. Try the previous page."
        ) : loaded.filter ? (
          "No matching titles. Try a different title or clear the search."
        ) : (
          "No titles have been prepared, flagged for review, or given an override yet."
        )}
      </p>
      {loaded.offset || settings.more ? (
        <div className="issue-pager" role="group" aria-label="Title pages">
          <PendingButton
            className="setup-secondary"
            blocked={stale || !loaded.offset}
            pending={pending && query.action === "previous"}
            pendingLabel="Loading titles…"
            onClick={() => request({ ...loaded, action: "previous", offset: loaded.offset - pageSize })}
          >
            Previous titles
          </PendingButton>
          <PendingButton
            className="setup-secondary"
            blocked={stale || !settings.more}
            pending={pending && query.action === "next"}
            pendingLabel="Loading titles…"
            onClick={() => request({ ...loaded, action: "next", offset: loaded.offset + pageSize })}
          >
            Next titles
          </PendingButton>
        </div>
      ) : null}
    </>
  );
}
