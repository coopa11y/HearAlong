import { lazy, Suspense, useEffect, useState, type ReactNode, type RefObject } from "react";
import { mediaProviderName, type MediaServerSummary, type SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { EmbyStep } from "./EmbyStep.js";
import { DraftPrompt, SettingsDialog } from "./SettingsDialog.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";
import { useDraftGuard } from "./useDraftGuard.js";

function ServerSetupUnavailable() {
  const edits = useDraftGuard();
  return (
    <div className="connection-check">
      <p role="alert">
        Profiles and folders couldn’t load. Check your connection and reload when ready. Reloading stops headphone audio
        and discards unsaved changes.
      </p>
      <button
        type="button"
        className="setup-secondary"
        onClick={event => {
          edits.guard(
            event.currentTarget.closest("dialog"),
            () => window.location.reload(),
            "Reloading will discard unsaved connection changes.",
          );
        }}
      >
        Reload HearAlong
      </button>
      <DraftPrompt {...edits} />
    </div>
  );
}

const ServerSetupSections = lazy(() =>
  import("./ServerSetupSections.js").catch(() => ({ default: ServerSetupUnavailable })),
);

export type ServerSetupSection = "access" | "media";
type ScopedStatus = { status?: SetupStatus; error?: string };

export function MediaServerManageDialog({
  row,
  current,
  serverId,
  initialSection,
  opener,
  onClose,
  onSaved,
  onConnectionSaved,
  accountAction,
  removeAction,
}: {
  row: MediaServerSummary;
  current?: SetupStatus | undefined;
  serverId?: string | undefined;
  initialSection?: ServerSetupSection | undefined;
  opener: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onSaved: (status: SetupStatus) => void;
  onConnectionSaved: () => void;
  accountAction?: ReactNode;
  removeAction?: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<ScopedStatus>({});
  const [attempt, setAttempt] = useState(0);
  const [connectionRevision, setConnectionRevision] = useState(0);
  useEffect(() => {
    if (!serverId) return;
    let cancelled = false;
    void setupApi
      .status(serverId)
      .then(status => {
        if (!cancelled) setSnapshot({ status });
      })
      .catch(error => {
        if (!cancelled)
          setSnapshot({ error: error instanceof Error ? error.message : "Could not load this server's settings." });
      });
    return () => {
      cancelled = true;
    };
  }, [serverId, attempt]);

  const status = current ?? snapshot.status;
  const provider = status?.readiness?.provider ?? status?.draft.emby.provider ?? row.provider;
  const name = status?.draft.emby.serverName || row.name;
  const url = status?.draft.emby.url || row.url || "";
  function saved(next: SetupStatus) {
    if (serverId) setSnapshot({ status: next });
    onSaved(next);
  }

  return (
    <SettingsDialog
      title={`Manage ${name} (${mediaProviderName(provider)})`}
      onClose={onClose}
      closePlacement="footer"
      closeLabel="Done"
      closeHint="Save changes in each section before selecting Done."
      returnFocusRef={opener}
      focusFallback="#section-emby .settings-disclosure-trigger"
    >
      <p>{url}</p>
      {snapshot.error ? (
        <>
          <p role="alert">{snapshot.error}</p>
          <button
            type="button"
            className="setup-secondary"
            onClick={() => {
              setSnapshot({});
              setAttempt(n => n + 1);
            }}
          >
            Retry server settings
          </button>
        </>
      ) : null}
      {!status && !snapshot.error ? <p role="status">Loading this media server's settings…</p> : null}
      {status ? (
        <>
          <SettingsDisclosure title="Connection" description="Edit the server type, URL, or credential.">
            <EmbyStep
              initialProvider={provider}
              initialUrl={url}
              initialServerName={name}
              {...(serverId ? { serverId } : {})}
              onComplete={next => {
                saved(next);
                setConnectionRevision(n => n + 1);
                onConnectionSaved();
              }}
            />
          </SettingsDisclosure>
          <div data-server-drafts>
            <Suspense fallback={<p role="status">Loading profiles and folders from this media server…</p>}>
              <ServerSetupSections
                key={JSON.stringify([provider, url, status.draft.emby.serverIdentity])}
                revision={connectionRevision}
                status={status}
                serverId={serverId}
                initialSection={initialSection}
                onSaved={saved}
              />
            </Suspense>
          </div>
          {accountAction}
        </>
      ) : null}
      {removeAction}
    </SettingsDialog>
  );
}
