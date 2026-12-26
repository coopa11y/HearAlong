import { Suspense, useState } from "react";
import type { ActivityNotification, SetupStatus } from "@hearalong/shared";
import { useBrowseMemory } from "./library/useBrowseMemory.js";
import { ListeningContext, type ListeningState } from "./components/listeningState.js";
import { usePageTitle, workspaceAccess } from "./components/workspaceAccess.js";
import { App } from "./App.js";
import { lazyPage } from "./components/lazyPage.js";
import { LoadingPage, PageFocus } from "./components/DeferredPage.js";
import { useSettingsNavigation } from "./setup/useSettingsNavigation.js";
import { DraftPrompt } from "./setup/SettingsDialog.js";
import { setupApi } from "./api/setupApi.js";
import { MediaServersContext } from "./components/mediaServersContext.js";
import { mediaServerPageUrl, selectedMediaServer } from "./api/mediaServerUrl.js";
import { usePreparationStatus } from "./setup/usePreparationStatus.js";
import { AppNavigation } from "./components/AppNavigation.js";
import { useNotifications } from "./activity/useNotifications.js";
import { WorkspaceNavigation } from "./components/workspaceNavigation.js";
import { ListeningIndicator } from "./components/ListeningIndicator.js";
import { auxiliaryView, visibleWorkspacePage, writeRoute, type ExtraView } from "./setup/settingsNavigation.js";
import { WorkspaceDestination } from "./components/WorkspaceDestination.js";

const AdminSettings = lazyPage(async () => (await import("./setup/AdminSettings.js")).AdminSettings);
const BrowsePage = lazyPage(async () => (await import("./library/BrowsePage.js")).BrowsePage);

type WorkspaceProps = {
  status: SetupStatus;
  updateAccount: (change: (current: SetupStatus) => SetupStatus) => void;
  onStatus: (next: SetupStatus) => void;
  onSignedOut: () => Promise<void>;
};
function useWorkspaceActions({ status, onStatus, updateAccount, onSignedOut }: WorkspaceProps) {
  const { route, open, chooseTab, close, navigate, restoreFocus, edits } = useSettingsNavigation(
    !status.locked,
    status.mode === "setup",
    status.account?.id,
  );
  const accountId = status.account?.id;
  const serverId = selectedMediaServer();
  const access = workspaceAccess(status, serverId);
  const { ready, needsServerSetup, initialTab } = access;
  const nowPlaying = () => navigate({ view: "playback" });
  function closeSettings() {
    if (!needsServerSetup) {
      close();
      return;
    }
    const origin = new URL(mediaServerPageUrl("default"), window.location.href);
    window.location.assign(writeRoute(origin, { view: "playback" }).href);
  }
  const showExtra = (destination: ExtraView) => navigate({ view: destination }, "pushState");
  async function finishSignOut() {
    nowPlaying();
    await onSignedOut();
  }
  async function signOut() {
    await setupApi.logout();
    await finishSignOut();
  }
  const openActivity = (notice: ActivityNotification) =>
    navigate(
      {
        view: "activity",
        section: notice.section,
        ...(notice.serverId ? { activityServer: notice.serverId } : {}),
      },
      "pushState",
    );
  function changeTab(tab: Parameters<typeof chooseTab>[0]) {
    if (route.view === "settings") chooseTab(tab);
    else navigate({ view: "settings", tab, from: "playback" });
  }
  function saveStatus(next: SetupStatus, section?: "library") {
    if (section === "library" && ready && accountId) {
      updateAccount(current => ({ ...current, draft: { ...current.draft, library: next.draft.library } }));
      return;
    }
    onStatus(!next.locked && !next.account && status.account ? { ...next, account: status.account } : next);
    if (status.mode === "setup" && next.mode === "ready") nowPlaying();
    else if (status.mode === "setup" && !status.ownerPasswordConfigured && next.ownerPasswordConfigured && !next.locked)
      changeTab("emby");
    else if (!ready && !next.locked && route.view !== "settings") {
      changeTab(initialTab);
    }
  }

  return {
    ...access,
    serverId,
    accountId,
    route,
    open,
    navigate,
    restoreFocus,
    edits,
    nowPlaying,
    closeSettings,
    showExtra,
    finishSignOut,
    signOut,
    openActivity,
    changeTab,
    saveStatus,
  };
}

export function Workspace(props: WorkspaceProps) {
  const { status, updateAccount } = props;
  const {
    isListener,
    canBrowse,
    listenerId,
    initialTab,
    ready,
    serverId,
    accountId,
    route,
    open,
    navigate,
    restoreFocus,
    edits,
    nowPlaying,
    closeSettings,
    showExtra,
    finishSignOut,
    signOut,
    openActivity,
    changeTab,
    saveStatus,
  } = useWorkspaceActions(props);
  const [listening, setListening] = useState<ListeningState>("idle");
  const browseMemory = useBrowseMemory(accountId, canBrowse);
  const { preparationStatus, retryPreparation } = usePreparationStatus(ready && !isListener);
  const notifications = useNotifications(ready && !isListener);
  const requested = visibleWorkspacePage(route, ready, isListener);
  const view = requested === "browse" && !canBrowse ? "playback" : requested;
  const extra = auxiliaryView(view);
  usePageTitle(view);

  const navigation = (current: ExtraView) => (
    <>
      <AppNavigation
        current={current}
        canBrowse={canBrowse}
        onNavigate={view => navigate({ view })}
        onOpenSettings={() => open(current)}
      />
      <ListeningIndicator />
    </>
  );
  return (
    <MediaServersContext.Provider value={status.mediaServers}>
      <ListeningContext.Provider value={{ state: listening, onNowPlaying: nowPlaying }}>
        <WorkspaceNavigation.Provider
          value={
            ready
              ? {
                  isAdmin: !isListener,
                  account: status.account,
                  open: showExtra,
                  openActivity,
                  notifications,
                  signOut,
                }
              : null
          }
        >
          {view === "settings" || view === "account" ? <DraftPrompt {...edits} /> : null}
          {ready ? (
            <App
              key={`${accountId ?? "setup"}:${serverId}`}
              visible={view === "playback"}
              onListeningChange={setListening}
              nextEpisodePreference={status.draft.playback.nextEpisodeBehavior}
              companionPreference={status.draft.playback}
              accountId={accountId}
              canControl={!isListener}
              canBrowse={canBrowse}
              noPlaybackGrant={status.account?.playbackAccess === "none"}
              onBrowse={() => navigate({ view: "browse" })}
              onOpenSettings={tab => open("playback", tab)}
              preparationStatus={preparationStatus}
              onRetryPreparation={retryPreparation}
            />
          ) : null}
          <Suspense key={view} fallback={<LoadingPage view={view} />}>
            {view === "settings" ? (
              <AdminSettings
                key={accountId ?? "setup"}
                status={status}
                navigation={
                  ready ? (
                    <AppNavigation
                      current="settings"
                      canBrowse={canBrowse}
                      onNavigate={view => navigate({ view })}
                      preparationStatus={preparationStatus}
                      onRetryPreparation={retryPreparation}
                      onOpenSettings={tab => {
                        if (tab) changeTab(tab);
                      }}
                    />
                  ) : null
                }
                selectedTab={route.view === "settings" ? route.tab : initialTab}
                onTabChange={changeTab}
                onStatus={saveStatus}
                onClose={closeSettings}
                onSignedOut={finishSignOut}
              />
            ) : null}
            {view === "browse" ? (
              <BrowsePage
                memory={browseMemory}
                key={`${accountId ?? "setup"}:${serverId}:${isListener}`}
                listenerId={listenerId}
                onNowPlaying={nowPlaying}
                preferences={status.draft.playback}
                onOpenSettings={tab => open("browse", tab)}
                preparationStatus={preparationStatus}
                onRetryPreparation={retryPreparation}
              />
            ) : null}
            {extra ? (
              <WorkspaceDestination
                page={extra}
                route={route}
                status={status}
                navigation={navigation(extra)}
                selectServer={activityServer => navigate({ view: "activity", activityServer, section: "library" })}
                preparation={preparationStatus}
                retry={retryPreparation}
                onStatus={saveStatus}
                updateAccount={updateAccount}
                onSignOut={signOut}
              />
            ) : null}
            <PageFocus restore={restoreFocus} />
          </Suspense>
        </WorkspaceNavigation.Provider>
      </ListeningContext.Provider>
    </MediaServersContext.Provider>
  );
}
