import { useEffect, useState } from "react";
import type { ActivityNotification, SetupStatus, SignedInAccount } from "@hearalong/shared";
import { App } from "./App.js";
import { AdminSettings } from "./setup/AdminSettings.js";
import { useSettingsNavigation } from "./setup/useSettingsNavigation.js";
import { BrowsePage } from "./library/BrowsePage.js";
import { OwnerLogin } from "./setup/OwnerLogin.js";
import { AUTH_REQUIRED_EVENT } from "./api/request.js";
import { setupApi } from "./api/setupApi.js";
import { MediaServersContext } from "./components/mediaServersContext.js";
import { mediaServerPageUrl, selectedMediaServer } from "./api/mediaServerUrl.js";
import { useSetupStatus } from "./setup/useSetupStatus.js";
import { usePreparationStatus } from "./setup/usePreparationStatus.js";
import { AppNavigation } from "./components/AppNavigation.js";
import { CompletePasswordReset } from "./account/CompletePasswordReset.js";
import { useNotifications } from "./activity/useNotifications.js";
import { WorkspaceNavigation } from "./components/workspaceNavigation.js";
import { ListeningIndicator } from "./components/ListeningIndicator.js";
import { auxiliaryView, visibleWorkspacePage, writeRoute, type ExtraView } from "./setup/settingsNavigation.js";
import { WorkspaceDestination } from "./components/WorkspaceDestination.js";

function browseAccess(account?: SignedInAccount) {
  return account?.role === "listener"
    ? { listenerId: account.id, canBrowse: account.canBrowse === true }
    : { listenerId: undefined, canBrowse: true };
}

function needsMediaServerSetup(status: SetupStatus): boolean {
  const selected = selectedMediaServer();
  return selected !== "default" && status.account?.role === "admin"
    && Boolean(status.mediaServers?.some(server => server.id === selected && !server.ready));
}

export function RootApp() {
  const { status, setStatus, error, refreshStatus } = useSetupStatus();
  useEffect(() => {
    const requireAuthentication = () => {
      setStatus(null);
      void refreshStatus();
    };
    window.addEventListener(AUTH_REQUIRED_EVENT, requireAuthentication);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, requireAuthentication);
  }, [refreshStatus, setStatus]);

  if (error) return <main className="startup-state"><h1>HearAlong</h1><div role="alert">{error}</div>
    <button type="button" onClick={() => void refreshStatus()}>Retry connection</button>
    {selectedMediaServer() !== "default" ? <a href={mediaServerPageUrl("default")}>Open the default media server</a> : null}
  </main>;
  if (!status) return <main className="startup-state"><h1>HearAlong</h1><p role="status">Loading configuration…</p></main>;
  if (status.passwordResetRequired) return <CompletePasswordReset onFinished={async () => { setStatus(null); await refreshStatus(); }} />;
  if (status.locked && status.ownerPasswordConfigured) return <OwnerLogin status={status} standalone onAuthenticated={setStatus} />;
  return <Workspace status={status} onStatus={(next) => {
    setStatus(next);
    if (status.mode === "setup" && next.mode === "ready" && !next.account) void refreshStatus();
  }} onSignedOut={async () => {
    setStatus(null);
    await refreshStatus();
  }} />;
}

function Workspace({ status, onStatus, onSignedOut }: {
  status: SetupStatus;
  onStatus: (next: SetupStatus) => void;
  onSignedOut: () => Promise<void>;
}) {
  const { route, open, chooseTab, close, navigate } = useSettingsNavigation(!status.locked, status.mode === "setup");
  const [joined, setJoined] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const accountId = status.account?.id;
  const isListener = status.account?.role === "listener";
  const { canBrowse, listenerId } = browseAccess(status.account);
  const needsServerSetup = needsMediaServerSetup(status);
  const serverSetupStep = status.mediaServers?.find(server => server.id === selectedMediaServer())?.nextStep ?? "access";
  const ready = !status.locked && status.mode === "ready" && !needsServerSetup;
  const { preparationStatus, retryPreparation } = usePreparationStatus(ready && !isListener);
  const notifications = useNotifications(ready && !isListener);
  const view = visibleWorkspacePage(route, ready, isListener);
  const showSettings = view === "settings";
  const showBrowse = view === "browse" && canBrowse;
  const extra = auxiliaryView(view);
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
      changeTab(needsServerSetup ? serverSetupStep : status.currentStep);
    }
  }
  const navigation = (current: ExtraView) => <><AppNavigation current={current} canBrowse={canBrowse}
    onNavigate={(view) => navigate({ view })} onOpenSettings={() => open(current)} />
    <ListeningIndicator joined={joined} reconnecting={reconnecting} onNowPlaying={nowPlaying} /></>;
  return <MediaServersContext.Provider value={status.mediaServers}>
    <WorkspaceNavigation.Provider value={ready ? { isAdmin: !isListener, account: status.account, open: showExtra, openActivity, notifications, signOut } : null}>
    {ready ? <App
      key={`${accountId ?? "setup"}:${selectedMediaServer()}`}
      visible={!showSettings && !showBrowse && !extra} onJoinedChange={setJoined} onConnectionChange={setReconnecting}
      nextEpisodePreference={status.draft.playback.nextEpisodeBehavior}
      companionPreference={status.draft.playback}
      accountId={accountId} canControl={!isListener} canBrowse={canBrowse}
      noPlaybackGrant={status.account?.playbackAccess === "none"}
      onBrowse={() => navigate({ view: "browse" })} onOpenSettings={(tab) => open("playback", tab)}
      preparationStatus={preparationStatus} onRetryPreparation={retryPreparation} /> : null}
    {showSettings ? <AdminSettings
    key={accountId ?? "setup"} status={status}
    navigation={!status.locked && status.mode === "ready" ? <AppNavigation current="settings" canBrowse={ready && canBrowse}
      onNavigate={(view) => navigate({ view })} preparationStatus={preparationStatus} onRetryPreparation={retryPreparation}
      onOpenSettings={(tab) => { if (tab) changeTab(tab); }} /> : null}
    selectedTab={route.view === "settings" ? route.tab : needsServerSetup ? serverSetupStep : status.currentStep}
    onTabChange={changeTab}
    joined={joined} reconnecting={reconnecting} onNowPlaying={nowPlaying}
    onStatus={saveStatus}
    onClose={closeSettings} onSignedOut={finishSignOut} /> : null}
    {showBrowse ? <BrowsePage key={accountId ?? "setup"}
    listenerId={listenerId} joined={joined} reconnecting={reconnecting} onNowPlaying={nowPlaying}
    preferences={status.draft.playback}
    onOpenSettings={(tab) => open("browse", tab)} preparationStatus={preparationStatus} onRetryPreparation={retryPreparation} /> : null}
    {extra ? <WorkspaceDestination page={extra} route={route} status={status} navigation={navigation(extra)}
      preparation={preparationStatus} retry={retryPreparation} onStatus={saveStatus}
      onSignOut={signOut} /> : null}
    </WorkspaceNavigation.Provider>
  </MediaServersContext.Provider>;
}
