import type { ReactNode } from "react";
import { mediaProviderName, type AudioPreparationStatus, type SetupStatus } from "@hearalong/shared";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { RouteLink } from "../components/RouteLink.js";
import { ArrIntegrationSettings } from "../setup/ArrIntegrationSettings.js";
import { PreparationHealth } from "./PreparationHealth.js";
import { PreparationIssuesNotice } from "./PreparationIssuesNotice.js";
import { ServerLibraryActivity } from "./ServerLibraryActivity.js";
import { SearchScheduleActivity } from "./SearchScheduleActivity.js";

export function ServerActivity({
  status,
  serverId,
  preparation,
  retry,
  navigation,
  selectServer,
}: {
  status: SetupStatus;
  serverId: string | undefined;
  preparation: AudioPreparationStatus | null;
  retry: (id: string) => Promise<void>;
  navigation: ReactNode;
  selectServer: (id: string) => void;
}) {
  const selected = status.mediaServers?.find(row => row.id === (serverId ?? selectedMediaServer()));
  const missing = serverId !== undefined && !selected?.ready;
  const server = selected?.id ?? selectedMediaServer();
  const label = `${selected?.name || status.draft.emby.serverName || "Media server"} (${mediaProviderName(selected?.provider ?? status.draft.emby.provider)})`;
  return (
    <main className="settings-page">
      {navigation}
      <header className="settings-header">
        <h1 tabIndex={-1} data-product-view-title>
          Server activity
        </h1>
      </header>
      <PreparationIssuesNotice status={preparation} onRetry={retry} />
      {missing ? (
        <section className="notice">
          <h2 id="activity-unavailable" tabIndex={-1}>
            Requested media server unavailable
          </h2>
          <p>Choose a configured server to view its activity. Installation health is still available below.</p>
          <ul>
            {status.mediaServers
              ?.filter(row => row.ready)
              .map(row => (
                <li key={row.id}>
                  <RouteLink
                    route={{ view: "activity", activityServer: row.id, section: "library" }}
                    onNavigate={() => selectServer(row.id)}
                  >
                    {row.name} ({mediaProviderName(row.provider)})
                  </RouteLink>
                </li>
              ))}
          </ul>
        </section>
      ) : (
        <ServerLibraryActivity key={server} server={server} name={label} />
      )}
      <section className="settings-panel setup-surface" aria-label="Shared work">
        <h2>This installation</h2>
        <h3 id="activity-preparation" tabIndex={-1}>
          Companion preparation
        </h3>
        <PreparationHealth status={preparation} />
        <h3 id="activity-inventory" tabIndex={-1}>
          Companion inventory and searches
        </h3>
        <ArrIntegrationSettings view="activity" />
        {status.account?.role === "admin" ? (
          <SearchScheduleActivity key={status.account.id} owner={status.account.owner} />
        ) : null}
      </section>
      <section className="settings-panel setup-surface" aria-label="About this installation">
        <h2>About this installation</h2>
        <p>HearAlong · Version {__APP_VERSION__}</p>
      </section>
    </main>
  );
}
