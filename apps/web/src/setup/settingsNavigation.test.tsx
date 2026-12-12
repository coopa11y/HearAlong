import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { readRoute, visibleWorkspacePage, writeRoute } from "./settingsNavigation.js";
import { useSettingsNavigation } from "./useSettingsNavigation.js";

function Harness() {
  const { route, open, chooseTab, close } = useSettingsNavigation(true);
  if (route.view === "settings") return <>
    <p>{route.tab}</p>
    <button onClick={() => chooseTab("companion-audio")}>Companion audio tab</button>
    <button onClick={close}>Close settings</button>
  </>;
  return <button id="product-open-settings" onClick={() => open(route.view)}>Open settings</button>;
}

describe("Settings navigation", () => {
  afterEach(() => {
    cleanup();
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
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
