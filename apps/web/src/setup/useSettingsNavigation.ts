import { useCallback, useEffect, useRef, useState } from "react";
import { lastSettingsTab, readRoute, rememberSettingsTab, sameRoute, writeRoute } from "./settingsNavigation.js";
import type { ExtraView, Route } from "./settingsNavigation.js";
import type { SettingsTab } from "./settingsTabs.js";
import { useDraftGuard } from "./useDraftGuard.js";

type Origin = Extract<Route, { view: "settings" }>["from"];

function shouldReturnToMenu(old: Route, route: Route, fromHistory: boolean) {
  const leavingSettings = old.view === "settings" && route.view !== "settings";
  const leavingAccount = old.view === "account" && route.view !== "account";
  if (fromHistory && (leavingSettings || leavingAccount)) return true;
  return (
    leavingSettings &&
    !window.history.state?.hearAlongNavigation &&
    (route.view === "playback" || route.view === "browse")
  );
}

export function useSettingsNavigation(canRestoreFocus: boolean, setupRequired = false, accountId?: string) {
  // Remember the route we left even if its code was still loading when we navigated away.
  const [{ route, old, fromHistory }, setNavigation] = useState(() => {
    const initial = readRoute(new URL(window.location.href));
    return { route: initial, old: initial, fromHistory: false };
  });
  const previousSetup = useRef(setupRequired);
  const edits = useDraftGuard();
  const { guard } = edits;
  const leaving = (route.view === "settings" || route.view === "account") && canRestoreFocus && !setupRequired;
  const confirmingBack = useRef(false);

  useEffect(() => {
    const previousUrl = window.location.href;
    const previousState = window.history.state;
    const warn = (event: BeforeUnloadEvent) => {
      if (document.querySelector(".settings-page [data-settings-draft]")) event.preventDefault();
    };
    const sync = () => {
      const next = readRoute(new URL(window.location.href));
      if (
        leaving &&
        next.view !== route.view &&
        !confirmingBack.current &&
        document.querySelector(".settings-page [data-settings-draft]")
      ) {
        // popstate is not cancellable. Restore this editor immediately and
        // replay only the destination the person explicitly confirmed.
        window.history.pushState(previousState, "", previousUrl);
        guard(document.querySelector(".settings-page"), () => {
          confirmingBack.current = true;
          window.history.back();
        });
        return;
      }
      confirmingBack.current = false;
      setNavigation(current =>
        sameRoute(next, current.route) ? current : { route: next, old: current.route, fromHistory: true },
      );
    };
    window.addEventListener("popstate", sync);
    window.addEventListener("hashchange", sync);
    if (leaving) window.addEventListener("beforeunload", warn);
    return () => {
      window.removeEventListener("popstate", sync);
      window.removeEventListener("hashchange", sync);
      window.removeEventListener("beforeunload", warn);
    };
  }, [leaving, route, guard]);

  useEffect(() => {
    if (canRestoreFocus && !setupRequired && route.view === "settings") rememberSettingsTab(route.tab, accountId);
  }, [accountId, canRestoreFocus, route, setupRequired]);

  const restoreFocus = useCallback(() => {
    if (!canRestoreFocus) return;
    const completedSetup = previousSetup.current && !setupRequired;
    previousSetup.current = setupRequired;
    if (completedSetup && route.view === "playback") {
      document.getElementById("now-playing-content")?.focus();
    } else if (shouldReturnToMenu(old, route, fromHistory)) {
      (document.getElementById("product-open-account") ?? document.getElementById("product-open-settings"))?.focus();
    } else if (route.view === "activity" && "section" in route && route.section) {
      (
        document.getElementById(`activity-${route.section}`) ?? document.getElementById("activity-unavailable")
      )?.focus();
    } else if (old.view !== route.view && route.view !== "settings") {
      document.querySelector<HTMLElement>("[data-product-view-title]")?.focus();
    }
  }, [canRestoreFocus, fromHistory, old, route, setupRequired]);

  function navigate(next: Route, method: "pushState" | "replaceState" = "pushState", owned = false) {
    if (method === "pushState" && sameRoute(next, route)) return;
    if (leaving && next.view !== route.view) {
      guard(document.querySelector(".settings-page"), () => commitNavigation(next, method, owned));
    } else commitNavigation(next, method, owned);
  }

  function commitNavigation(next: Route, method: "pushState" | "replaceState", owned: boolean) {
    window.history[method](
      { hearAlongSettingsEntry: owned, hearAlongNavigation: true },
      "",
      writeRoute(new URL(window.location.href), next),
    );
    setNavigation({ route: next, old: route, fromHistory: false });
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

  return { route, open, chooseTab, close, navigate, restoreFocus, edits };
}
