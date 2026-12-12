import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { OwnerLogin } from "./OwnerLogin.js";
import { SecurityStep } from "./SecurityStep.js";
import { SettingsFormContext } from "./SettingsFormContext.js";
import { SettingsTabContent } from "./SettingsTabContent.js";
import { defaultAdminSettingsTab, settingsSections, settingsTabs, type SettingsTab } from "./settingsTabs.js";
import { SettingsDisclosure } from "./SettingsDisclosure.js";
import { selectedMediaServer } from "../api/mediaServerUrl.js";
import { mediaProviderName } from "@hearalong/shared";
import { useNarrowSettings } from "./useNarrowSettings.js";
import { ListeningIndicator } from "../components/ListeningIndicator.js";
import { SettingsPageHeader } from "./SettingsPageHeader.js";

function groupsForSection(id: SettingsTab, initialConfiguration: boolean): SettingsTab {
  return initialConfiguration && id === "security" ? "security" : settingsSections[id].tab;
}

function visibleTabs(status: SetupStatus) {
  return settingsTabs.filter(({ id }) => {
    if (id === "diagnostics") return status.account?.role === "admin";
    if (id === "plugins") return status.account?.owner === true;
    if (status.mode === "setup") return id === "security" || (status.ownerPasswordConfigured &&
      (id === "library" || id === "companion-audio" || id === "emby"));
    return status.account?.role !== "listener" && id !== "security";
  });
}

export function AdminSettings({ status, selectedTab: requestedTab, onTabChange, onStatus, onClose, onSignedOut, joined, reconnecting, onNowPlaying, navigation }: {
  status: SetupStatus;
  selectedTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onStatus: (status: SetupStatus) => void;
  onClose: () => void;
  onSignedOut: () => Promise<void>;
  joined?: boolean;
  reconnecting?: boolean;
  onNowPlaying?: () => void;
  navigation?: ReactNode;
}) {
  const narrow = useNarrowSettings();
  const chooserId = useId();
  const initialConfiguration = status.mode === "setup";
  const tabs = visibleTabs(status);
  const group = groupsForSection(requestedTab, initialConfiguration);
  const selectedTab = tabs.some(({ id }) => id === group) ? group : tabs[0]?.id ?? defaultAdminSettingsTab;
  // Older deep links still open these sections, but their only editor is now the server dialog.
  const serverSection = requestedTab === "access" || requestedTab === "media" ? requestedTab : undefined;
  const selectedSection = selectedTab !== group || requestedTab === "review" ? selectedTab : serverSection ? "emby" : requestedTab;
  const currentServer = status.mediaServers?.find(server => server.id === selectedMediaServer());
  const hasSelectedServer = Boolean(currentServer || (status.draft.emby.url && status.draft.emby.apiKeyConfigured));
  const currentServerLabel = `${currentServer?.name || status.draft.emby.serverName || "Media server"} (${mediaProviderName(currentServer?.provider ?? status.draft.emby.provider)})`;
  const [visited, setVisited] = useState(() => new Set([selectedTab]));
  if (!visited.has(selectedTab)) setVisited(new Set(visited).add(selectedTab));
  const lastSelection = useRef({ tab: selectedTab, section: selectedSection });
  const settingsPage = useRef<HTMLElement>(null);
  const entered = useRef(false);

  useLayoutEffect(() => {
    if (status.locked) return;
    const entering = !entered.current;
    entered.current = true;
    const previous = lastSelection.current;
    lastSelection.current = { tab: selectedTab, section: selectedSection };
    const focusSection = selectedSection !== selectedTab || (previous.tab === selectedTab && previous.section !== selectedSection);
    const trigger = focusSection ? document.getElementById(`section-${selectedSection}`)
      ?.querySelector<HTMLButtonElement>(".settings-disclosure-trigger") : null;
    const target = document.getElementById(narrow ? chooserId : `tab-${selectedTab}`);
    if (entering && !trigger && target) {
      settingsPage.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
      target.focus({ preventScroll: true });
    } else {
      (trigger ?? target)?.focus();
    }
  }, [status.locked, selectedSection, selectedTab, narrow, chooserId]);

  function sections(tab: SettingsTab): SettingsTab[] {
    return (Object.keys(settingsSections) as SettingsTab[]).filter((id) =>
      groupsForSection(id, initialConfiguration) === tab && id !== "review" &&
      id !== "access" && id !== "media" && id !== "arr-integration" &&
      (id !== "security" || status.account?.owner !== false));
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, current: number) {
    const count = tabs.length;
    const next = ["ArrowDown", "ArrowRight"].includes(event.key) ? (current + 1) % count
      : ["ArrowUp", "ArrowLeft"].includes(event.key) ? (current - 1 + count) % count
        : event.key === "Home" ? 0
          : event.key === "End" ? count - 1
            : null;
    if (next === null) return;
    event.preventDefault();
    const item = tabs[next];
    if (item?.id === requestedTab) document.getElementById(`tab-${item.id}`)?.focus();
    else if (item) onTabChange(item.id);
  }

  return (
    <main className="settings-page" ref={settingsPage}>
      {navigation}
      <SettingsPageHeader status={status} hasNavigation={Boolean(navigation)} selectedTab={selectedTab} onTabChange={onTabChange}
        onClose={onClose} onStatus={onStatus} onSignedOut={onSignedOut} />
      <ListeningIndicator joined={joined} reconnecting={reconnecting} onNowPlaying={onNowPlaying} />
      {status.locked ? <section className="settings-panel setup-surface">
        {status.ownerPasswordConfigured ? <OwnerLogin status={status} onAuthenticated={onStatus} /> :
          <SecurityStep locked initialOwnerName={status.draft.ownerName} onUnlocked={onStatus} onComplete={onStatus} />}
      </section> : <div className="settings-layout">
        <nav className="settings-tabs" aria-label="Settings sections">
          {narrow ? <label htmlFor={chooserId} className="setup-field"><span>Settings section</span>
            <select id={chooserId} value={selectedTab} onChange={(event) => {
              const tab = tabs.find(item => item.id === event.currentTarget.value);
              if (tab) onTabChange(tab.id);
            }}>
              {tabs.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label> : <div role="tablist" aria-label="Settings" aria-orientation="vertical">
            {tabs.map((item, index) => <button key={item.id} id={`tab-${item.id}`} role="tab" type="button"
              aria-selected={selectedTab === item.id} aria-controls={`panel-${item.id}`} tabIndex={selectedTab === item.id ? 0 : -1}
              onClick={() => onTabChange(item.id)} onKeyDown={(event) => moveTab(event, index)}>{item.label}</button>)}
          </div>}
        </nav>
        {tabs.map((item) => <section key={item.id} className="settings-panel setup-surface" id={`panel-${item.id}`}
          role={narrow ? "region" : "tabpanel"} aria-labelledby={narrow ? `section-title-${item.id}` : `tab-${item.id}`}
          hidden={selectedTab !== item.id}>
          {visited.has(item.id) && (item.id !== "diagnostics" || selectedTab === item.id) ? <SettingsFormContext.Provider value={{ active: selectedTab === item.id }}>
            <h2 id={`section-title-${item.id}`} className={narrow ? "sr-only" : undefined}>{item.label}</h2>
            {hasSelectedServer && (item.id === "emby" || item.id === "accounts") ? <p className="settings-lead">
              Selected media server: {currentServerLabel}
            </p> : null}
            {sections(item.id).map((section) => {
              const info = settingsSections[section];
              const content = <SettingsTabContent tab={section} status={status} serverSection={serverSection}
                openArr={selectedSection === "arr-integration"} onStatus={onStatus} onTabChange={onTabChange} />;
              return ["accounts", "security", "plugins", "diagnostics"].includes(item.id) ? <div key={section}>{content}</div> :
                <div key={section} id={`section-${section}`}>
                  <SettingsDisclosure title={info.title} description={info.description}
                    active={selectedTab === item.id && selectedSection === section}>
                    {content}
                  </SettingsDisclosure>
                </div>;
            })}
          </SettingsFormContext.Provider> : null}
        </section>)}
      </div>}
      {!navigation ? <footer className="settings-about" aria-label="About HearAlong">
        <p>HearAlong · Version {__APP_VERSION__} · <a href="/docs/troubleshooting.html">Troubleshooting guide</a></p>
      </footer> : null}
    </main>
  );
}
