import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { lastSettingsTab, readRoute, rememberSettingsTab, sameRoute, writeRoute } from "./settingsNavigation.js";
import type { ExtraView, Route } from "./settingsNavigation.js";
import type { SettingsTab } from "./settingsTabs.js";

type Origin = Extract<Route, { view: "settings" }>["from"];

export function useSettingsNavigation(canRestoreFocus: boolean, setupRequired = false, accountId?: string) {
  const [route, setRoute] = useState(() => readRoute(new URL(window.location.href)));
  const previous = useRef(route);
  const previousSetup = useRef(setupRequired);
  const fromHistory = useRef(false);

  useEffect(() => {
    const sync = () => {
      const next = readRoute(new URL(window.location.href));
      if (sameRoute(next, previous.current)) return;
      fromHistory.current = true;
      setRoute(next);
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  useEffect(() => {
    if (canRestoreFocus && !setupRequired && route.view === "settings") rememberSettingsTab(route.tab, accountId);
  }, [accountId, canRestoreFocus, route, setupRequired]);

  useLayoutEffect(() => {
    if (!canRestoreFocus) return;
    const old = previous.current;
    previous.current = route;
    const completedSetup = previousSetup.current && !setupRequired;
    previousSetup.current = setupRequired;
    const leavingSettings = old.view === "settings" && route.view !== "settings";
    const fromAccountMenu = old.view === "account" && old.view !== route.view;
    if (completedSetup && route.view === "playback") {
      document.getElementById("now-playing-content")?.focus();
    } else if ((fromHistory.current && (leavingSettings || fromAccountMenu)) ||
        (leavingSettings && !window.history.state?.hearAlongNavigation && (route.view === "playback" || route.view === "browse"))) {
      (document.getElementById("product-open-account") ?? document.getElementById("product-open-settings"))?.focus();
    } else if (route.view === "activity" && "section" in route && route.section) {
      (document.getElementById(`activity-${route.section}`) ?? document.getElementById("activity-unavailable"))?.focus();
    } else if (old.view !== route.view && route.view !== "settings") {
      document.querySelector<HTMLElement>("[data-product-view-title]")?.focus();
    }
    fromHistory.current = false;
  }, [canRestoreFocus, route, setupRequired]);

  function navigate(next: Route, method: "pushState" | "replaceState" = "pushState", owned = false) {
    fromHistory.current = false;
    if (method === "pushState" && sameRoute(next, route)) return;
    window.history[method]({ hearAlongSettingsEntry: owned, hearAlongNavigation: true }, "", writeRoute(new URL(window.location.href), next));
    setRoute(next);
  }

  function open(from: Origin | ExtraView, requested?: SettingsTab) {
    const tab = requested ?? lastSettingsTab(accountId);
    navigate({ view: "settings", from: from === "browse" ? from : "playback", tab }, "pushState", true);
  }

  function chooseTab(tab: SettingsTab) {
    if (route.view !== "settings") return;
    navigate({ ...route, tab }, "replaceState", window.history.state?.hearAlongSettingsEntry === true);
  }

  function close() {
    if (route.view !== "settings") return;
    if (window.history.state?.hearAlongSettingsEntry === true) window.history.back();
    else navigate({ view: route.from === "browse" ? "browse" : "playback" });
  }

  return { route, open, chooseTab, close, navigate };
}
