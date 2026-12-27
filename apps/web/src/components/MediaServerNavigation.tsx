import { useContext, useRef, useState } from "react";
import { mediaProviderName } from "@hearalong/shared";
import { mediaServerPageUrl, selectedMediaServer } from "../api/mediaServerUrl.js";
import { MediaServersContext } from "./mediaServersContext.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";

export function MediaServerNavigation() {
  const rows = useContext(MediaServersContext)?.filter(row => row.ready) ?? [];
  const current = selectedMediaServer();
  const target =
    window.location.hash === "#activity" ? new URLSearchParams(window.location.search).get("activityServer") : null;
  const override = Boolean(target && target !== current);
  const [choice, choose] = useState(current);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!rows.length || (!override && rows.length === 1 && rows[0]?.id === current)) return null;
  const validChoice = rows.some(row => row.id === choice);
  const canSwitch = validChoice && (choice !== current || override);
  const selected = rows.find(row => row.id === current);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="media-server-switch"
        aria-haspopup="dialog"
        onClick={() => {
          choose(current);
          setOpen(true);
        }}
      >
        <span className="sr-only">Media server: </span>
        {selected ? (
          <span className="server-switch-label">
            <span className="server-switch-name">{selected.name}</span>{" "}
            <span className="server-switch-provider">({mediaProviderName(selected.provider)})</span>
          </span>
        ) : (
          "Choose a server"
        )}
      </button>
      {open ? (
        <SettingsDialog title="Switch media server" onClose={() => setOpen(false)} returnFocusRef={trigger}>
          <form
            className="media-server-navigation"
            onSubmit={event => {
              event.preventDefault();
              if (canSwitch) window.location.assign(mediaServerPageUrl(choice));
            }}
          >
            <label>
              <span>Media server</span>{" "}
              <select value={validChoice ? choice : ""} onChange={event => choose(event.target.value)}>
                {!validChoice ? (
                  <option value="" disabled>
                    Choose a media server
                  </option>
                ) : null}
                {rows.map(row => (
                  <option key={row.id} value={row.id}>
                    {row.name} ({mediaProviderName(row.provider)})
                  </option>
                ))}
              </select>
            </label>
            <button type="submit" disabled={!canSwitch}>
              Switch server
            </button>
          </form>
        </SettingsDialog>
      ) : null}
    </>
  );
}
