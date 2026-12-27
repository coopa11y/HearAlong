import type { KeyboardEvent } from "react";
import type { SettingsTab } from "./settingsTabs.js";

export function SettingsTabBar({
  narrow,
  chooserId,
  onFocus,
  onBlur,
  tabs,
  requestedTab,
  selectedTab,
  onTabChange,
}: {
  narrow: boolean;
  chooserId: string;
  onFocus: () => void;
  onBlur: () => void;
  tabs: readonly { id: SettingsTab; label: string }[];
  requestedTab: SettingsTab;
  selectedTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
}) {
  function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
    // Key repeat can run ahead of the next paint. Advance from selection, not the old focus.
    const current = tabs.findIndex(item => item.id === selectedTab);
    const count = tabs.length;
    const next = ["ArrowDown", "ArrowRight"].includes(event.key)
      ? (current + 1) % count
      : ["ArrowUp", "ArrowLeft"].includes(event.key)
        ? (current - 1 + count) % count
        : event.key === "Home"
          ? 0
          : event.key === "End"
            ? count - 1
            : null;
    if (next === null) return;
    event.preventDefault();
    const item = tabs[next];
    if (item && item.id !== requestedTab) onTabChange(item.id);
  }

  return (
    <nav className="settings-tabs" aria-label="Settings sections" onFocus={onFocus} onBlur={onBlur}>
      {narrow ? (
        <label htmlFor={chooserId} className="setup-field">
          <span>Settings section</span>
          <select
            id={chooserId}
            value={selectedTab}
            onChange={event => {
              const tab = tabs.find(item => item.id === event.currentTarget.value);
              if (tab) onTabChange(tab.id);
            }}
          >
            {tabs.map(item => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <div role="tablist" aria-label="Settings" aria-orientation="vertical">
          {tabs.map(item => (
            <button
              key={item.id}
              id={`tab-${item.id}`}
              role="tab"
              type="button"
              aria-selected={selectedTab === item.id}
              aria-controls={`panel-${item.id}`}
              tabIndex={selectedTab === item.id ? 0 : -1}
              onClick={() => onTabChange(item.id)}
              onKeyDown={moveTab}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </nav>
  );
}
