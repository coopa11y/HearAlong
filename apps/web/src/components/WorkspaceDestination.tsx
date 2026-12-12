import type { ReactNode } from "react";
import type { AudioPreparationStatus, SetupStatus } from "@hearalong/shared";
import { AccountPage } from "../account/AccountPage.js";
import { ServerActivity } from "../activity/ServerActivity.js";
import type { ExtraView, readRoute } from "../setup/settingsNavigation.js";

type Route = ReturnType<typeof readRoute>;

export function WorkspaceDestination({ page, status, route, navigation, preparation, retry, onStatus, onSignOut }: {
  page: ExtraView;
  status: SetupStatus;
  route: Route;
  navigation: ReactNode;
  preparation: AudioPreparationStatus | null;
  retry: (id: string) => Promise<void>;
  onStatus: (status: SetupStatus) => void;
  onSignOut: () => Promise<void>;
}) {
  if (page === "activity") return <ServerActivity status={status} navigation={navigation}
    serverId={"activityServer" in route ? route.activityServer : undefined} preparation={preparation} retry={retry} />;
  return <AccountPage status={status} navigation={navigation} onStatus={onStatus} onSignOut={onSignOut}
    showSecurity={route.view === "settings" && route.tab === "security"} />;
}
