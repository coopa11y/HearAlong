import { keepPreviousData, QueryClient, useQuery } from "@tanstack/react-query";
import { useRef, useState, type MouseEvent } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { setupApi } from "../api/setupApi.js";
import { PendingButton } from "../components/PendingButton.js";
import { AccessStep } from "./AccessStep.js";
import { MediaPathsStep } from "./MediaPathsStep.js";
import type { ServerSetupSection } from "./MediaServerManageDialog.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";

export default function ServerSetupSections({
  status,
  serverId,
  initialSection,
  revision,
  onSaved,
}: {
  revision: number;
  status: SetupStatus;
  serverId?: string | undefined;
  initialSection?: ServerSetupSection | undefined;
  onSaved: (status: SetupStatus) => void;
}) {
  const { access, mediaPaths, emby } = status.draft;
  const provider = status.readiness?.provider ?? emby.provider;
  const profilesTrigger = useRef<HTMLButtonElement>(null);
  // Retain compatible drafts while refreshing choices after a credential change.
  const [client] = useState(() => new QueryClient());
  const { data, error, isFetching, refetch } = useQuery(
    {
      queryKey: ["media-server-options", status.account?.id, serverId ?? selectedMediaServer(), revision],
      placeholderData: keepPreviousData,
      queryFn: ({ signal }) => setupApi.options(serverId, signal),
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      networkMode: "always",
    },
    client,
  );
  const [previous, setPrevious] = useState(data);
  if (data && previous !== data) setPrevious(data);
  const options = data ?? previous ?? null;
  function retry(event: MouseEvent<HTMLButtonElement>) {
    if (isFetching) return;
    const button = event.currentTarget;
    void refetch({ cancelRefetch: false }).then(result => {
      if (
        result.isSuccess &&
        (document.activeElement === button || (!button.isConnected && document.activeElement === document.body))
      )
        profilesTrigger.current?.focus();
    });
  }

  return (
    <>
      {isFetching ? <p role="status">Loading profiles and folders from this media server…</p> : null}
      {error ? (
        <div className="connection-check">
          <p role="alert">{error.message}</p>
          <PendingButton
            className="setup-secondary"
            pending={isFetching}
            pendingLabel="Retrying media server options…"
            onClick={retry}
          >
            Retry media server options
          </PendingButton>
        </div>
      ) : null}
      <SettingsDisclosure
        title="Profiles and devices"
        description={
          status.readiness?.capabilities?.libraryAccess === "token"
            ? "Confirm library access and choose playback devices for this server."
            : "Choose the profile and playback devices for this server."
        }
        active={initialSection === "access"}
        triggerRef={profilesTrigger}
      >
        {options ? (
          <AccessStep
            unavailable={isFetching || Boolean(error)}
            provider={provider}
            options={options}
            initialUserId={access.userId}
            initialAllowAll={access.allowAllDevices}
            initialDevices={access.allowedDevices}
            serverId={serverId}
            onComplete={onSaved}
          />
        ) : (
          <p>Profiles and devices are not available yet.</p>
        )}
      </SettingsDisclosure>
      <SettingsDisclosure
        title="Primary media folders"
        description="Map this server's video paths to the same files inside HearAlong."
        active={initialSection === "media"}
      >
        {status.draft.mediaPathsOverride || options || mediaPaths.length > 0 ? (
          <MediaPathsStep
            override={status.draft.mediaPathsOverride}
            provider={provider}
            options={options}
            saved={mediaPaths}
            serverId={serverId}
            onComplete={onSaved}
          />
        ) : (
          <p>Folder suggestions are not available yet.</p>
        )}
      </SettingsDisclosure>
    </>
  );
}
