import { useState } from "react";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { browseShareUrl, type BrowseShareFilters } from "./browseUrl.js";

export function BrowseShareLink({ filters }: { filters: BrowseShareFilters }) {
  const [open, setOpen] = useState(false);
  const [includeSearch, setIncludeSearch] = useState(false);
  const [notice, setNotice] = useState("");
  const link = open ? browseShareUrl(filters, includeSearch) : "";
  return (
    <>
      <button
        type="button"
        className="refresh-library"
        aria-haspopup="dialog"
        onClick={event => {
          event.currentTarget.focus();
          setNotice("");
          setIncludeSearch(false);
          setOpen(true);
        }}
      >
        Copy Browse link
      </button>
      {open ? (
        <SettingsDialog title="Copy Browse link" onClose={() => setOpen(false)}>
          <p>
            This link includes your current filters. Recipients need to sign in as an administrator and can only see
            their own authorized catalog.
          </p>
          {filters.search.trim() ? (
            <label>
              <input
                type="checkbox"
                checked={includeSearch}
                onChange={event => {
                  setIncludeSearch(event.currentTarget.checked);
                  setNotice("");
                }}
              />{" "}
              Include my search text
            </label>
          ) : null}
          <label className="setup-field">
            <span>Browse link</span>
            <input readOnly value={link} onFocus={event => event.currentTarget.select()} />
          </label>
          <button
            type="button"
            className="setup-secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                setNotice("Browse link copied.");
              } catch {
                setNotice("Automatic copying is unavailable. Select and copy the Browse link field.");
              }
            }}
          >
            Copy link
          </button>
          <p role="status">{notice}</p>
        </SettingsDialog>
      ) : null}
    </>
  );
}
