import { useId, useLayoutEffect, useRef } from "react";
import type { SettingsTab } from "./settingsTabs.js";
import { useNarrowSettings } from "./useNarrowSettings.js";
// Let the selected state reach the accessibility tree before focusing the tab.
// Updating both together can make Chrome and NVDA announce each arrow twice.
function focusSelectedTab(target: HTMLElement, previous: Element) {
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (document.activeElement === previous) target.focus();
    });
  });
  return () => cancelAnimationFrame(frame);
}

function tabToRestore(target: HTMLElement | null, focused: Element | null) {
  return target && focused && target !== focused && focused.getAttribute("role") === "tab" ? { target, focused } : null;
}

export function useTabFocus(locked: boolean, selectedTab: SettingsTab, selectedSection: SettingsTab) {
  const narrow = useNarrowSettings();
  const chooserId = useId();
  const lastSelection = useRef({ tab: selectedTab, section: selectedSection });
  const settingsPage = useRef<HTMLElement>(null);
  const entered = useRef(false);
  const navFocused = useRef(false);

  useLayoutEffect(() => {
    if (locked) return;
    const entering = !entered.current;
    entered.current = true;
    const previous = lastSelection.current;
    lastSelection.current = { tab: selectedTab, section: selectedSection };
    // A breakpoint replaces only the navigation control. Keep caret and focus in any editor.
    if (!entering && previous.tab === selectedTab && previous.section === selectedSection) {
      if (navFocused.current) document.getElementById(narrow ? chooserId : `tab-${selectedTab}`)?.focus();
      return;
    }
    const focusSection =
      selectedSection !== selectedTab || (previous.tab === selectedTab && previous.section !== selectedSection);
    const trigger = focusSection
      ? document
          .getElementById(`section-${selectedSection}`)
          ?.querySelector<HTMLButtonElement>(".settings-disclosure-trigger")
      : null;
    const target = document.getElementById(narrow ? chooserId : `tab-${selectedTab}`);
    const restore = tabToRestore(target, document.activeElement);
    if (!entering && !trigger && !narrow && restore) {
      return focusSelectedTab(restore.target, restore.focused);
    }
    if (entering && !trigger && target) {
      settingsPage.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
      target.focus({ preventScroll: true });
    } else {
      const destination = trigger ?? target;
      if (destination !== document.activeElement) destination?.focus();
    }
  }, [locked, selectedSection, selectedTab, narrow, chooserId]);
  return {
    narrow,
    chooserId,
    settingsPage,
    onFocus: () => {
      navFocused.current = true;
    },
    onBlur: () => {
      navFocused.current = false;
    },
  };
}
