import { useState, type ReactNode } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { OwnerLogin } from "./OwnerLogin.js";
import { SecurityStep } from "./SecurityStep.js";
import { SettingsFormContext } from "./SettingsFormContext.js";
import { SettingsTabContent } from "./SettingsTabContent.js";
import { defaultAdminSettingsTab, settingsSections, settingsTabs, type SettingsTab } from "./settingsTabs.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { mediaProviderName } from "@hearalong/shared";
import { SettingsTabBar } from "./SettingsTabBar.js";
import { useTabFocus } from "./useTabFocus.js";
import { ListeningIndicator } from "../components/ListeningIndicator.js";
import { SettingsPageHeader } from "./SettingsPageHeader.js";

function groupsForSection(id: SettingsTab, initialConfiguration: boolean): SettingsTab {
  return initialConfiguration && id === "security" ? "security" : settingsSections[id].tab;
}

function selectedServerContext(status: SetupStatus) {
  const currentServer = status.mediaServers?.find(server => server.id === selectedMediaServer());
  const hasSelectedServer = Boolean(currentServer || (status.draft.emby.url && status.draft.emby.apiKeyConfigured));
  const currentServerLabel = `${currentServer?.name || status.draft.emby.serverName || "Media server"} (${mediaProviderName(currentServer?.provider ?? status.draft.emby.provider)})`;
  return { hasSelectedServer, currentServerLabel };
}

function visibleTabs(status: SetupStatus) {
  const selected = status.mediaServers?.find(server => server.id === selectedMediaServer());
  return settingsTabs.filter(({ id }) => {
    if (id === "diagnostics" || id === "plugins") return status.account?.role === "admin";
    if (id === "accounts" && selected?.ready === false) return false;
    if (status.mode === "setup")
      return (
        (id === "security" && status.account?.owner !== false) ||
        (status.ownerPasswordConfigured && (id === "library" || id === "companion-audio" || id === "emby"))
      );
    return status.account?.role !== "listener" && id !== "security";
  });
}

export function AdminSettings({
  status,
  selectedTab: requestedTab,
  onTabChange,
  onStatus,
  onClose,
  onSignedOut,
  navigation,
}: {
  status: SetupStatus;
  selectedTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onStatus: (status: SetupStatus, section?: "library") => void;
  onClose: () => void;
  onSignedOut: () => Promise<void>;
  navigation?: ReactNode;
}) {
  const initialConfiguration = status.mode === "setup";
  const tabs = visibleTabs(status);
  const group = groupsForSection(requestedTab, initialConfiguration);
  const selectedTab = tabs.some(({ id }) => id === group) ? group : (tabs[0]?.id ?? defaultAdminSettingsTab);
  // Older deep links still open these sections, but their only editor is now the server dialog.
  const serverSection = requestedTab === "access" || requestedTab === "media" ? requestedTab : undefined;
  const selectedSection =
    selectedTab !== group || requestedTab === "review" ? selectedTab : serverSection ? "emby" : requestedTab;
  const { hasSelectedServer, currentServerLabel } = selectedServerContext(status);
  const [visited, setVisited] = useState(() => new Set([selectedTab]));
  if (!visited.has(selectedTab)) setVisited(new Set(visited).add(selectedTab));
  const { settingsPage, ...navigationProps } = useTabFocus(status.locked, selectedTab, selectedSection);
  const { narrow } = navigationProps;
  function sections(tab: SettingsTab): SettingsTab[] {
    return (Object.keys(settingsSections) as SettingsTab[]).filter(
      id =>
        groupsForSection(id, initialConfiguration) === tab &&
        id !== "review" &&
        id !== "access" &&
        id !== "media" &&
        id !== "arr-integration" &&
        (id !== "security" || status.account?.owner !== false),
    );
  }

  return (
    <main className="settings-page" ref={settingsPage}>
      {navigation}
      <SettingsPageHeader
        status={status}
        hasNavigation={Boolean(navigation)}
        selectedTab={selectedTab}
        onTabChange={onTabChange}
        onClose={onClose}
        onStatus={onStatus}
        onSignedOut={onSignedOut}
      />
      <ListeningIndicator />
      {status.workerPolicyPending ? (
        <p className="setup-next-step">
          Settings saved locally. The worker update is pending. HearAlong retries automatically every minute.
        </p>
      ) : null}
      {status.locked ? (
        <section className="settings-panel setup-surface">
          {status.ownerPasswordConfigured ? (
            <OwnerLogin status={status} onAuthenticated={onStatus} />
          ) : (
            <SecurityStep
              locked
              initialOwnerName={status.draft.ownerName}
              onUnlocked={onStatus}
              onComplete={onStatus}
            />
          )}
        </section>
      ) : (
        <div className="settings-layout">
          <SettingsTabBar
            {...navigationProps}
            tabs={tabs}
            requestedTab={requestedTab}
            selectedTab={selectedTab}
            onTabChange={onTabChange}
          />
          {tabs.map(item => (
            <section
              key={item.id}
              className="settings-panel setup-surface"
              id={`panel-${item.id}`}
              role={narrow ? "region" : "tabpanel"}
              aria-labelledby={narrow ? `section-title-${item.id}` : `tab-${item.id}`}
              hidden={selectedTab !== item.id}
            >
              {visited.has(item.id) && (item.id !== "diagnostics" || selectedTab === item.id) ? (
                <SettingsFormContext.Provider
                  value={{ active: selectedTab === item.id, workerPending: Boolean(status.workerPolicyPending) }}
                >
                  <h2 id={`section-title-${item.id}`} className={narrow ? "sr-only" : undefined}>
                    {item.label}
                  </h2>
                  {hasSelectedServer && (item.id === "emby" || item.id === "accounts") ? (
                    <p className="settings-lead">Selected media server: {currentServerLabel}</p>
                  ) : null}
                  {sections(item.id).map(section => {
                    const info = settingsSections[section];
                    const content = (
                      <SettingsTabContent
                        tab={section}
                        status={status}
                        serverSection={serverSection}
                        openArr={selectedSection === "arr-integration"}
                        onStatus={onStatus}
                        onTabChange={onTabChange}
                      />
                    );
                    if (initialConfiguration && !hasSelectedServer && section === "emby") {
                      return (
                        <div key={section} id="section-emby">
                          {content}
                        </div>
                      );
                    }
                    return ["accounts", "security", "plugins", "diagnostics"].includes(item.id) ? (
                      <div key={section}>{content}</div>
                    ) : (
                      <div key={section} id={`section-${section}`}>
                        <SettingsDisclosure
                          title={info.title}
                          description={info.description}
                          active={selectedTab === item.id && selectedSection === section}
                        >
                          {content}
                        </SettingsDisclosure>
                      </div>
                    );
                  })}
                </SettingsFormContext.Provider>
              ) : null}
            </section>
          ))}
        </div>
      )}
      {!navigation ? (
        <footer className="settings-about" aria-label="About HearAlong">
          {initialConfiguration ? (
            <a className="setup-secondary" href="/docs/getting-started.html" target="_blank" rel="noopener noreferrer">
              Setup guide (opens in a new tab)
            </a>
          ) : null}
          <p>
            HearAlong · Version {__APP_VERSION__} · <a href="/docs/troubleshooting.html">Troubleshooting guide</a>
          </p>
        </footer>
      ) : null}
    </main>
  );
}
