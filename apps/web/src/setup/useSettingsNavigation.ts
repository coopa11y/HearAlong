import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { lastSettingsTab, readRoute, rememberSettingsTab, writeRoute } from "./settingsNavigation.js";
import type { ExtraView } from "./settingsNavigation.js";
import type { SettingsTab } from "./settingsTabs.js";

type Route = ReturnType<typeof readRoute>;
type Origin = Extract<Route, { view: "settings" }>["from"];

export function useSettingsNavigation(canRestoreFocus: boolean, setupRequired = false) {
  const [route, setRoute] = useState(() => readRoute(new URL(window.location.href)));
  const previous = useRef(route);
  const previousSetup = useRef(setupRequired);
  const fromHistory = useRef(false);

  useEffect(() => {
    const sync = () => {
      fromHistory.current = true;
      setRoute(readRoute(new URL(window.location.href)));
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
    };
  }, []);

  useEffect(() => {
    if (route.view === "settings") rememberSettingsTab(route.tab);
  }, [route]);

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
        (leavingSettings && (route.view === "playback" || route.view === "browse"))) {
      (document.getElementById("product-open-account") ?? document.getElementById("product-open-settings"))?.focus();
    } else if (route.view === "activity" && "section" in route && route.section) {
      document.getElementById(`activity-${route.section}`)?.focus();
    } else if (old.view !== route.view && route.view !== "settings") {
      document.querySelector<HTMLElement>("[data-product-view-title]")?.focus();
    }
    fromHistory.current = false;
  }, [canRestoreFocus, route, setupRequired]);

  function navigate(next: Route, method: "pushState" | "replaceState" = "replaceState", owned = false) {
    fromHistory.current = false;
    window.history[method]({ hearAlongSettingsEntry: owned }, "", writeRoute(new URL(window.location.href), next));
    setRoute(next);
  }


  function open(from: Origin | ExtraView, requested?: SettingsTab) {
    const tab = requested ?? lastSettingsTab();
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
