import { useRef, useState } from "react";
import { mediaProviderName, type MediaServerSummary, type SetupStatus } from "@hearalong/shared";
import { mediaServerPageUrl, selectedMediaServer } from "../api/mediaServerUrl.js";
import { setupApi } from "../api/setupApi.js";
import { EmbyStep } from "./EmbyStep.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { ConnectionRecords } from "./ConnectionRecords.js";
import { ConnectionTestBatch, type ConnectionTestJob } from "./ConnectionTestBatch.js";
import { RemoveConnection } from "./RemoveConnection.js";
import { MediaServerManageDialog, type ServerSetupSection } from "./MediaServerManageDialog.js";

function mediaServerRows(status: SetupStatus): MediaServerSummary[] {
  const draft = status.draft.emby;
  return (
    status.mediaServers ??
    (draft.url && draft.apiKeyConfigured
      ? [
          {
            id: "default",
            name: draft.serverName || mediaProviderName(draft.provider),
            provider: draft.provider ?? "emby",
            url: draft.url,
            ready: status.mode === "ready",
          },
        ]
      : [])
  );
}

function connectionChecks(rows: MediaServerSummary[]): ConnectionTestJob[] {
  return rows
    .filter(row => Boolean(row.url))
    .map(row => {
      const name = `${row.name} (${mediaProviderName(row.provider)})`;
      return {
        name,
        check: async signal => {
          await setupApi.options(row.id, signal);
          return [{ name, message: "Connection verified." }];
        },
      };
    });
}

function readiness(row: MediaServerSummary) {
  if (row.ready) return "Ready";
  if (row.nextStep === "access") return "Needs profile and device setup";
  if (row.nextStep === "media") return "Needs folder mapping";
  return "Needs setup";
}

function ManageServerButton({
  row,
  onManage,
}: {
  row: MediaServerSummary;
  onManage: (button: HTMLButtonElement) => void;
}) {
  const label = `${row.name} (${mediaProviderName(row.provider)})`;
  return (
    <button
      type="button"
      className="setup-secondary"
      aria-label={`Manage ${label}`}
      onClick={event => {
        event.currentTarget.focus();
        onManage(event.currentTarget);
      }}
    >
      Manage
    </button>
  );
}

function AddMediaServerButton({ primary, onAdd }: { primary: boolean; onAdd: () => void }) {
  return (
    <button
      id="add-media-server"
      type="button"
      aria-haspopup="dialog"
      className={primary ? "setup-primary" : "setup-secondary"}
      onClick={event => {
        event.currentTarget.focus();
        onAdd();
      }}
    >
      Add media server
    </button>
  );
}

export function MediaServerSettings({
  status,
  initialSection,
  onComplete,
  onAccounts,
}: {
  status: SetupStatus;
  initialSection?: ServerSetupSection | undefined;
  onComplete: (status: SetupStatus) => void;
  onAccounts: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState<{ id: string; section?: ServerSetupSection | undefined }>();
  const [dismissedLink, setDismissedLink] = useState<ServerSetupSection>();
  const manageOpener = useRef<HTMLButtonElement>(null);
  const [notice, setNotice] = useState("");
  const [connectionRevision, setConnectionRevision] = useState(0);
  const selected = selectedMediaServer();
  const rows = mediaServerRows(status);
  const canAdd = !rows.length || (status.mode === "ready" && rows.length < 4);
  const linked =
    initialSection && initialSection !== dismissedLink ? { id: selected, section: initialSection } : undefined;
  const management = managing ?? linked;
  const managed = rows.find(row => row.id === management?.id);
  const checks = connectionChecks(rows);
  function closeManage() {
    setManaging(undefined);
    setDismissedLink(initialSection);
  }
  function done(next: SetupStatus) {
    setAdding(false);
    setNotice("Media server saved. Open Manage to set up its profile and primary media folders.");
    onComplete(next);
  }
  const addAction = canAdd ? (
    <AddMediaServerButton primary={status.mode === "setup"} onAdd={() => setAdding(true)} />
  ) : null;
  return (
    <>
      {checks.length ? (
        <ConnectionTestBatch
          key={JSON.stringify([connectionRevision, rows.map(({ id, provider, url }) => [id, provider, url])])}
          label="Test all media servers"
          jobs={checks}
          leadingAction={addAction}
        />
      ) : (
        addAction
      )}
      <p role="status">{notice}</p>
      {rows.length ? (
        <ConnectionRecords
          label="Media server connections"
          firstColumn="Server"
          fields={["Type", "URL", "Status"]}
          actions
          rows={rows.map(row => ({
            id: row.id,
            title: row.name,
            values: [
              mediaProviderName(row.provider),
              row.url,
              `${readiness(row)}${row.id === selected ? " · Current view" : ""}`,
            ],
            actions: (
              <ManageServerButton
                row={row}
                onManage={button => {
                  manageOpener.current = button;
                  setManaging({ id: row.id, section: row.nextStep });
                }}
              />
            ),
          }))}
        />
      ) : (
        <p>No media server connection configured.</p>
      )}
      {managed && !adding ? (
        <MediaServerManageDialog
          key={managed.id}
          row={managed}
          opener={manageOpener}
          onClose={closeManage}
          initialSection={management?.section}
          current={managed.id === selected ? status : undefined}
          serverId={managed.id === selected ? undefined : managed.id}
          onConnectionSaved={() => setConnectionRevision(revision => revision + 1)}
          onSaved={next => {
            if (managed.id === selected) onComplete(next);
            else if (next.mediaServers) onComplete({ ...status, mediaServers: next.mediaServers });
          }}
          removeAction={
            managed.url ? (
              <RemoveConnection
                name={managed.name}
                description="Disconnects this server from HearAlong and removes its saved connection and playback access. It does not delete media files or accounts."
                unavailable={
                  managed.id === "default" && rows.length > 1
                    ? "Remove the other media servers before removing the default connection."
                    : undefined
                }
                onRemove={async () => {
                  const next = await setupApi.removeMediaServer(managed.id, managed.url!);
                  closeManage();
                  setNotice(`${managed.name} removed from HearAlong.`);
                  if (managed.id === selected && selected !== "default")
                    window.location.replace(mediaServerPageUrl("default", "emby"));
                  else if (selected === "default") onComplete(next);
                  else onComplete({ ...status, mediaServers: next.mediaServers ?? [] });
                  return true;
                }}
              />
            ) : null
          }
          accountAction={
            status.mode !== "ready" || !managed.ready ? null : managed.id !== selected ? (
              <a href={mediaServerPageUrl(managed.id, "accounts")}>HearAlong account access</a>
            ) : (
              <button
                type="button"
                className="setup-secondary"
                onClick={() => {
                  closeManage();
                  onAccounts();
                }}
              >
                HearAlong account access
              </button>
            )
          }
        />
      ) : null}
      {adding ? (
        <SettingsDialog
          title="Add media server"
          onClose={() => setAdding(false)}
          closeLabel="Cancel"
          closePlacement="footer"
          focusFallback="#add-media-server:not([hidden]), #section-emby .settings-disclosure-trigger"
        >
          <EmbyStep initialUrl="" initialServerName="" add={rows.length > 0} onComplete={done} />
        </SettingsDialog>
      ) : null}
    </>
  );
}
