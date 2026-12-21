import type { ReactNode } from "react";
import type { AudioPreparationStatus, SetupStatus } from "@hearalong/shared";
import { AccountPage } from "../account/AccountPage.js";
import { ServerActivity } from "../activity/ServerActivity.js";
import type { ExtraView, readRoute } from "../setup/settingsNavigation.js";

type Route = ReturnType<typeof readRoute>;

export function WorkspaceDestination({ page, status, route, navigation, preparation, retry, selectServer, onStatus, updateAccount, onSignOut }: {
  page: ExtraView;
  status: SetupStatus;
  route: Route;
  navigation: ReactNode;
  selectServer: (id: string) => void;
  preparation: AudioPreparationStatus | null;
  retry: (id: string) => Promise<void>;
  onStatus: (status: SetupStatus) => void;
  updateAccount: (change: (current: SetupStatus) => SetupStatus) => void;
  onSignOut: () => Promise<void>;
}) {
  if (page === "activity") return <ServerActivity selectServer={selectServer} status={status} navigation={navigation}
    serverId={"activityServer" in route ? route.activityServer : undefined} preparation={preparation} retry={retry} />;
  return <AccountPage key={status.account?.id} updateAccount={updateAccount} status={status} navigation={navigation} onStatus={onStatus} onSignOut={onSignOut}
    showSecurity={route.view === "settings" && route.tab === "security"} />;
}
