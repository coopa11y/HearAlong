import { useLayoutEffect } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  lastSettingsTab,
  readRoute,
  rememberSettingsTab,
  sameRoute,
  visibleWorkspacePage,
  writeRoute,
} from "./settingsNavigation.js";
import { useSettingsNavigation } from "./useSettingsNavigation.js";
import { mediaServerPageUrl } from "../api/mediaServerUrl.js";

function Harness() {
  const { route, open, chooseTab, close, restoreFocus } = useSettingsNavigation(true);
  useLayoutEffect(restoreFocus, [restoreFocus]);
  if (route.view === "settings")
    return (
      <>
        <p>{route.tab}</p>
        <button onClick={() => chooseTab("companion-audio")}>Companion audio tab</button>
        <button onClick={close}>Close settings</button>
      </>
    );
  return (
    <button id="product-open-settings" onClick={() => open(route.view)}>
      Open settings
    </button>
  );
}

describe("Settings navigation", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
  });

  it("keeps the last administrative destination separate for each account", () => {
    rememberSettingsTab("accounts", "first");
    expect(lastSettingsTab("second")).toBe("emby");
    rememberSettingsTab("library", "second");
    expect(lastSettingsTab("first")).toBe("accounts");
    expect(lastSettingsTab("second")).toBe("library");
    expect(lastSettingsTab()).toBe("emby");
  });

  it("compares destinations by meaning, not property insertion order", () => {
    const route = { view: "activity", activityServer: "a", section: "library" } as const;
    expect(sameRoute(route, readRoute(writeRoute(new URL("http://localhost/"), route)))).toBe(true);
    expect(sameRoute(route, { ...route, activityServer: "b" })).toBe(false);
    expect(sameRoute(route, { ...route, section: "inventory" })).toBe(false);
    expect(
      sameRoute(
        { view: "settings", tab: "accounts", from: "browse" },
        { view: "settings", tab: "accounts", from: "playback" },
      ),
    ).toBe(false);
  });

  it("prefers an explicit workspace switch to a previous activity notification target", () => {
    window.history.replaceState(null, "", "/?server=old&activityServer=notified&activitySection=library#activity");
    const target = (id: string) => new URL(mediaServerPageUrl(id), location.href);
    expect(target("other").searchParams.get("server")).toBe("other");
    expect(target("default").searchParams.has("server")).toBe(false);
    for (const id of ["default", "other", "old"]) {
      expect(readRoute(target(id))).toEqual({ view: "activity", section: "library" });
    }
  });

  it("round-trips a Settings section without discarding unrelated URL parameters", () => {
    const url = new URL("http://localhost/?other=keep#setup");
    const route = { view: "settings", tab: "emby", from: "playback" } as const;
    const encoded = writeRoute(url, route);
    expect(readRoute(encoded)).toEqual(route);
    expect(encoded.searchParams.get("other")).toBe("keep");
  });

  it("goes back and forward without stepping through visited tabs, restores focus, and remembers the last tab", async () => {
    window.history.replaceState(null, "", "/#browse");
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    fireEvent.click(screen.getByRole("button", { name: "Companion audio tab" }));
    expect(new URL(window.location.href).searchParams.get("settingsTab")).toBe("companion-audio");
    window.history.back();
    await waitFor(() => expect(screen.getByRole("button", { name: "Open settings" })).toHaveFocus());
    expect(window.location.hash).toBe("#browse");
    window.history.forward();
    expect(await screen.findByText("companion-audio")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close settings" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Open settings" })).toHaveFocus());
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByText("companion-audio")).toBeInTheDocument();
  });

  it("opens the current companion audio Settings deep link", () => {
    window.history.replaceState(null, "", "/?settingsTab=companion-audio#settings");
    render(<Harness />);
    expect(screen.getByText("companion-audio")).toBeInTheDocument();
  });

  it("starts on Media servers when there is no saved tab or explicit section", () => {
    expect(readRoute(new URL("http://localhost/#settings"))).toMatchObject({ view: "settings", tab: "emby" });
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByText("emby")).toBeInTheDocument();
  });

  it("opens the remembered tab rather than the last subsection from the Settings menu", () => {
    window.localStorage.setItem("hearalong.settings.last-tab.v1", "arr-integration");
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Open settings" }));
    expect(screen.getByText("plugins")).toBeInTheDocument();
    expect(window.location.search).toContain("settingsTab=plugins");
  });

  it("maps the old Users link to the administrator Settings tab, without exposing it to listeners", () => {
    const route = readRoute(new URL("https://hearalong.test/?server=fixture#users"));
    expect(route).toEqual({ view: "settings", tab: "accounts", from: "playback" });
    expect(visibleWorkspacePage(route, true, false)).toBe("settings");
    expect(visibleWorkspacePage(route, true, true)).toBe("account");
  });
});
