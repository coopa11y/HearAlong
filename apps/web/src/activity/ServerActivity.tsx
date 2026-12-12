import type { ReactNode } from "react";
import { mediaProviderName, type AudioPreparationStatus, type SetupStatus } from "@hearalong/shared";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { ArrIntegrationSettings } from "../setup/ArrIntegrationSettings.js";
import { PreparationHealth } from "./PreparationHealth.js";
import { PreparationIssuesNotice } from "./PreparationIssuesNotice.js";
import { ServerLibraryActivity } from "./ServerLibraryActivity.js";

export function ServerActivity({ status, serverId, preparation, retry, navigation }: {
  status: SetupStatus;
  serverId: string | undefined;
  preparation: AudioPreparationStatus | null;
  retry: (id: string) => Promise<void>;
  navigation: ReactNode;
}) {
  const selected = status.mediaServers?.find(row => row.id === serverId && row.ready)
    ?? status.mediaServers?.find(row => row.id === selectedMediaServer());
  const server = selected?.id ?? selectedMediaServer();
  const label = `${selected?.name || status.draft.emby.serverName || "Media server"} (${mediaProviderName(selected?.provider ?? status.draft.emby.provider)})`;
  return <main className="settings-page">
    {navigation}
    <header className="settings-header"><h2 tabIndex={-1} data-product-view-title>Server activity</h2></header>
    <PreparationIssuesNotice status={preparation} onRetry={retry} />
    <ServerLibraryActivity key={server} server={server} name={label} />
    <section className="settings-panel setup-surface" aria-label="Shared work">
      <h3>This installation</h3>
      <h4 id="activity-preparation" tabIndex={-1}>Companion preparation</h4>
      <PreparationHealth status={preparation} />
      <h4 id="activity-inventory" tabIndex={-1}>Companion inventory and searches</h4>
      <ArrIntegrationSettings view="activity" />
    </section>
    <section className="settings-panel setup-surface" aria-label="About this installation">
      <h3>About this installation</h3><p>HearAlong · Version {__APP_VERSION__}</p>
    </section>
  </main>;
}
