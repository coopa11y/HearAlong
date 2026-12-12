import { defaultAdminSettingsTab, settingsSections, settingsTab, type SettingsTab } from "./settingsTabs.js";

import type { ActivitySection } from "@hearalong/shared";

type Origin = "browse" | "playback";
export type ExtraView = "activity" | "account";
type Route = { view: Origin } | { view: ExtraView; section?: ActivitySection; activityServer?: string } | { view: "settings"; tab: SettingsTab; from: Origin };

export function visibleWorkspacePage(route: Route, ready: boolean, listener: boolean): "settings" | Origin | ExtraView {
  if (!ready) return "settings";
  if (route.view === "settings") {
    if (listener || ["playback", "history", "security"].includes(route.tab)) return "account";
    return "settings";
  }
  if (listener && route.view === "activity") return "playback";
  return route.view;
}

export function auxiliaryView(view: ReturnType<typeof visibleWorkspacePage>): ExtraView | null {
  return view === "playback" || view === "browse" || view === "settings" ? null : view;
}

export function readRoute(url: URL): Route {
  if (url.hash === "#settings") {
    const from = url.searchParams.get("returnView");
    return {
      view: "settings", tab: settingsTab(url.searchParams.get("settingsTab") ?? defaultAdminSettingsTab),
      from: from === "browse" ? from : "playback",
    };
  }
  const extra = url.hash.slice(1);
  if (extra === "users") return { view: "settings", tab: "accounts", from: "playback" };
  if (extra === "activity" || extra === "account") {
    const section = url.searchParams.get("activitySection");
    const activityServer = url.searchParams.get("activityServer");
    return { view: extra, ...(extra === "activity" && (section === "provider" || section === "library" || section === "preparation" || section === "inventory") ? { section } : {}),
      ...(extra === "activity" && activityServer ? { activityServer } : {}) };
  }
  return { view: url.hash === "#browse" ? "browse" : "playback" };
}

export function writeRoute(url: URL, route: Route): URL {
  const next = new URL(url);
  for (const key of ["settingsTab", "returnView", "activitySection", "activityServer"]) next.searchParams.delete(key);
  if (route.view === "settings") {
    next.searchParams.set("settingsTab", route.tab);
    next.searchParams.set("returnView", route.from);
  }
  if ("section" in route && route.view === "activity" && route.section) next.searchParams.set("activitySection", route.section);
  if ("activityServer" in route && route.view === "activity" && route.activityServer) next.searchParams.set("activityServer", route.activityServer);
  next.hash = route.view === "playback" ? "" : route.view;
  return next;
}

const lastTabKey = "hearalong.settings.last-tab.v1";

export function lastSettingsTab(): SettingsTab {
  try {
    const value = window.localStorage.getItem(lastTabKey);
    if (!value) return defaultAdminSettingsTab;
    const group = settingsSections[settingsTab(value)].tab;
    return group === "playback" || group === "history" ? defaultAdminSettingsTab : group;
  }
  catch { return defaultAdminSettingsTab; }
}

export function rememberSettingsTab(tab: SettingsTab) {
  try { window.localStorage.setItem(lastTabKey, tab); }
  catch { /* Navigation still works when storage is disabled. */ }
}
