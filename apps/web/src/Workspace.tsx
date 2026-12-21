import { useEffect, useState } from "react";
import type { ActivityNotification, SetupStatus } from "@hearalong/shared";
import { useBrowseMemory } from "./library/useBrowseMemory.js";
import { ListeningContext, type ListeningState } from "./components/listeningState.js";
import { actions } from "./messages.js";
import { App } from "./App.js";
import { AdminSettings } from "./setup/AdminSettings.js";
import { useSettingsNavigation } from "./setup/useSettingsNavigation.js";
import { BrowsePage } from "./library/BrowsePage.js";
import { setupApi } from "./api/setupApi.js";
import { MediaServersContext } from "./components/mediaServersContext.js";
import { mediaServerPageUrl, selectedMediaServer } from "./api/mediaServerUrl.js";
import { usePreparationStatus } from "./setup/usePreparationStatus.js";
import { AppNavigation } from "./components/AppNavigation.js";
import { useNotifications } from "./activity/useNotifications.js";
import { WorkspaceNavigation } from "./components/workspaceNavigation.js";
import { ListeningIndicator } from "./components/ListeningIndicator.js";
import { auxiliaryView, visibleWorkspacePage, writeRoute, type ExtraView, type Route } from "./setup/settingsNavigation.js";
import { WorkspaceDestination } from "./components/WorkspaceDestination.js";

function workspaceAccess(status: SetupStatus, selected: string) {
  const { account } = status;
  const isListener = account?.role === "listener";
  const server = status.mediaServers?.find(item => item.id === selected);
  const needsServerSetup = selected !== "default" && account?.role === "admin" && server?.ready === false;
  const configured = !status.locked && status.mode === "ready";
  return {
    isListener,
    canBrowse: !isListener || account.canBrowse === true,
    listenerId: isListener ? account.id : undefined,
    configured,
    needsServerSetup,
    initialTab: needsServerSetup ? server.nextStep ?? "access" : status.currentStep,
    ready: configured && !needsServerSetup,
  };
}

function usePageTitle(view: Route["view"]) {
  useEffect(() => {
    document.title = (view === "settings" ? "Settings" : actions[view]) + " · HearAlong";
    return () => { document.title = "HearAlong"; };
  }, [view]);
}

export function Workspace({ status, onStatus, updateAccount, onSignedOut }: {
  status: SetupStatus;
  updateAccount: (change: (current: SetupStatus) => SetupStatus) => void;
  onStatus: (next: SetupStatus) => void;
  onSignedOut: () => Promise<void>;
}) {
  const { route, open, chooseTab, close, navigate } = useSettingsNavigation(!status.locked, status.mode === "setup", status.account?.id);
  const [listening, setListening] = useState<ListeningState>("idle");
  const accountId = status.account?.id;
  const serverId = selectedMediaServer();
  const { isListener, canBrowse, listenerId, configured, needsServerSetup, initialTab, ready } = workspaceAccess(status, serverId);
  const browseMemory = useBrowseMemory(accountId, canBrowse);
  const { preparationStatus, retryPreparation } = usePreparationStatus(ready && !isListener);
  const notifications = useNotifications(ready && !isListener);
  const requested = visibleWorkspacePage(route, ready, isListener);
  const view = requested === "browse" && !canBrowse ? "playback" : requested;
  const extra = auxiliaryView(view);
  usePageTitle(view);

  const nowPlaying = () => navigate({ view: "playback" });
  function closeSettings() {
    if (!needsServerSetup) { close(); return; }
    const origin = new URL(mediaServerPageUrl("default"), window.location.href);
    window.location.assign(writeRoute(origin, { view: "playback" }).href);
  }
  const showExtra = (destination: ExtraView) => navigate({ view: destination }, "pushState");
  async function finishSignOut() { nowPlaying(); await onSignedOut(); }
  async function signOut() { await setupApi.logout(); await finishSignOut(); }
  const openActivity = (notice: ActivityNotification) => navigate({
    view: "activity", section: notice.section, ...(notice.serverId ? { activityServer: notice.serverId } : {}),
  }, "pushState");
  function changeTab(tab: Parameters<typeof chooseTab>[0]) {
    if (route.view === "settings") chooseTab(tab);
    else navigate({ view: "settings", tab, from: "playback" });
  }
  function saveStatus(next: SetupStatus) {
    onStatus(!next.locked && !next.account && status.account ? { ...next, account: status.account } : next);
    if (status.mode === "setup" && next.mode === "ready") nowPlaying();
    else if (status.mode === "setup" && !status.ownerPasswordConfigured && next.ownerPasswordConfigured && !next.locked) changeTab("emby");
    else if (!ready && !next.locked && route.view !== "settings") {
      changeTab(initialTab);
    }
  }

  const navigation = (current: ExtraView) => <><AppNavigation current={current} canBrowse={canBrowse}
    onNavigate={(view) => navigate({ view })} onOpenSettings={() => open(current)} />
    <ListeningIndicator /></>;
  return <MediaServersContext.Provider value={status.mediaServers}>
    <ListeningContext.Provider value={{ state: listening, onNowPlaying: nowPlaying }}>
      <WorkspaceNavigation.Provider value={ready ? {
        isAdmin: !isListener, account: status.account, open: showExtra, openActivity, notifications, signOut,
      } : null}>
        {ready ? <App
          key={`${accountId ?? "setup"}:${serverId}`}
          visible={view === "playback"} onListeningChange={setListening}
          nextEpisodePreference={status.draft.playback.nextEpisodeBehavior}
          companionPreference={status.draft.playback}
          accountId={accountId} canControl={!isListener} canBrowse={canBrowse}
          noPlaybackGrant={status.account?.playbackAccess === "none"}
          onBrowse={() => navigate({ view: "browse" })} onOpenSettings={(tab) => open("playback", tab)}
          preparationStatus={preparationStatus} onRetryPreparation={retryPreparation} /> : null}
        {view === "settings" ? <AdminSettings
          key={accountId ?? "setup"} status={status}
          navigation={configured ? <AppNavigation current="settings" canBrowse={ready && canBrowse}
            onNavigate={(view) => navigate({ view })} preparationStatus={preparationStatus} onRetryPreparation={retryPreparation}
            onOpenSettings={(tab) => { if (tab) changeTab(tab); }} /> : null}
          selectedTab={route.view === "settings" ? route.tab : initialTab}
          onTabChange={changeTab}
          onStatus={saveStatus}
          onClose={closeSettings} onSignedOut={finishSignOut} /> : null}
        {view === "browse" ? <BrowsePage memory={browseMemory} key={`${accountId ?? "setup"}:${serverId}:${isListener}`}
          listenerId={listenerId} onNowPlaying={nowPlaying}
          preferences={status.draft.playback}
          onOpenSettings={(tab) => open("browse", tab)} preparationStatus={preparationStatus} onRetryPreparation={retryPreparation} /> : null}
        {extra ? <WorkspaceDestination page={extra} route={route} status={status} navigation={navigation(extra)}
          selectServer={activityServer => navigate({ view: "activity", activityServer, section: "library" })}
          preparation={preparationStatus} retry={retryPreparation} onStatus={saveStatus}
          updateAccount={updateAccount} onSignOut={signOut} /> : null}
      </WorkspaceNavigation.Provider>
    </ListeningContext.Provider>
  </MediaServersContext.Provider>;
}
