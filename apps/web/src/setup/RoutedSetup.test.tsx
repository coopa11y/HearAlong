import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MediaConnectionResult, SetupStatus, SetupStep } from "@hearalong/shared";
import { RootApp } from "../RootApp.js";
import { AUTH_REQUIRED_EVENT } from "../api/request.js";

const connection: MediaConnectionResult = {
  serverName: "Home Emby",
  users: [{ id: "owner", name: "Owner" }],
  devices: [{ id: "tv", name: "Fixture TV" }],
  libraries: [{ name: "Movies", paths: ["/mnt/Movies"] }],
};

function initialStatus(locked = false): SetupStatus {
  return {
    mode: "setup",
    locked,
    ownerPasswordConfigured: false,
    currentStep: "security",
    completedSteps: [],
    draft: {
      ownerName: "",
      emby: { url: "", serverName: "", apiKeyConfigured: false },
      access: { userId: "", userName: "", allowAllDevices: true, allowedDevices: [] },
      mediaPaths: [],
      companionAudio: { source: "embedded", pathMappings: [], processingDevice: "cpu", minimumConfidence: 0.9 },
      arrIntegration: {
        enabled: false,
        sourcePolicy: "keep",
        retentionDays: 7,
        automaticRepair: false,
        companionCandidateLimit: 3,
        replaceUnhealthyPrimary: false,
      },
      playback: { nextEpisodeBehavior: "always", primaryLanguage: "eng" },
      library: { refreshIntervalMinutes: 360 },
    },
  };
}

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
}

describe("routed setup and authentication", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("unlocks first-run setup with the one-time code", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => json(initialStatus(input.endsWith("/status")))),
    );
    render(<RootApp />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Setup code" }), {
      target: { value: "ABCD-EFGH-IJKL" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Unlock setup" }));
    expect(await screen.findByRole("tab", { name: "Owner security", selected: true })).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Owner name" })).toBeVisible();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
  });

  it("lets a listener retry incomplete setup and sign out without opening administrator settings", async () => {
    let loggedOut = false;
    let fail = false;
    window.history.replaceState(null, "", "/?settingsTab=security#settings");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input === "/api/auth/logout") {
          loggedOut = true;
          return new Response(null, { status: 204 });
        }
        if (loggedOut) return json({ ...initialStatus(true), ownerPasswordConfigured: true });
        if (fail) return new Response(JSON.stringify({ error: "Service offline" }), { status: 503 });
        return json({
          ...initialStatus(),
          ownerPasswordConfigured: true,
          account: { id: "listener", username: "Listener", role: "listener", owner: false },
          mediaServers: [{ id: "another", provider: "jellyfin", name: "Other", ready: true }],
        });
      }),
    );
    render(<RootApp />);
    expect(await screen.findByRole("heading", { name: "Waiting for media server setup" })).toHaveFocus();
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.getByRole("button", { name: /Choose a server/ })).toBeVisible();
    const retry = screen.getByRole("button", { name: "Check again" });
    fail = true;
    fireEvent.click(retry);
    expect(await screen.findByRole("alert")).toHaveTextContent("Service offline");
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByText("Setup is still incomplete.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("textbox", { name: "Username" })).toHaveFocus();
  });

  it("offers an exit from an unfinished server without unusable workspace or access links", async () => {
    window.history.replaceState(null, "", "/?server=other&settingsTab=accounts#settings");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          ...initialStatus(),
          mode: "ready",
          ownerPasswordConfigured: true,
          account: { id: "admin", username: "Administrator", role: "admin", owner: false },
          mediaServers: [
            { id: "default", provider: "emby", name: "Main", ready: true },
            { id: "other", provider: "jellyfin", name: "Other", ready: false, nextStep: "access" },
          ],
        }),
      ),
    );
    render(<RootApp />);
    expect(await screen.findByRole("tab", { name: "Media servers", selected: true })).toHaveFocus();
    expect(screen.getByText(/Close settings to return to the default server/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Close settings" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Now Playing" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Users and access" })).toBeNull();
  });

  it("does not offer the owner-only security tab to other administrators during setup", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({
          ...initialStatus(),
          ownerPasswordConfigured: true,
          completedSteps: ["security"],
          account: { id: "admin", username: "Administrator", role: "admin", owner: false },
        }),
      ),
    );
    render(<RootApp />);
    expect(await screen.findByRole("tab", { name: "Media servers", selected: true })).toBeVisible();
    expect(screen.queryByRole("tab", { name: "Owner security" })).toBeNull();
  });

  it("clears private Settings after sign-out even when public status fails", async () => {
    let loggedOut = false;
    let reachable = false;
    window.history.replaceState(null, "", "/?settingsTab=security#settings");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input === "/api/auth/logout") {
          loggedOut = true;
          return new Response(null, { status: 204 });
        }
        if (input !== "/api/setup/status") return json({});
        if (loggedOut && !reachable) return new Response(JSON.stringify({ error: "Fixture outage" }), { status: 503 });
        if (loggedOut) return json({ ...initialStatus(true), mode: "ready", ownerPasswordConfigured: true });
        return json({
          ...initialStatus(),
          mode: "ready",
          ownerPasswordConfigured: true,
          currentStep: "review",
          account: { id: "owner", username: "Owner", role: "admin", owner: true },
        });
      }),
    );
    render(<RootApp />);
    expect(await screen.findByRole("textbox", { name: "Owner name" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(await screen.findByRole("button", { name: "Retry connection" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Owner name" })).not.toBeInTheDocument();
    reachable = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry connection" }));
    expect(await screen.findByRole("textbox", { name: "Username" })).toHaveFocus();
  });

  it("keeps the sign-in form and its error after a failed credential check", async () => {
    const fetcher = vi.fn(async (input: string) =>
      input === "/api/setup/login"
        ? new Response(JSON.stringify({ error: "The username or password is incorrect." }), { status: 401 })
        : json({ ...initialStatus(true), mode: "ready", ownerPasswordConfigured: true }),
    );
    vi.stubGlobal("fetch", fetcher);
    render(<RootApp />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Username" }), { target: { value: "Fixture" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "fixture-invalid" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The username or password is incorrect.");
    expect(screen.getByLabelText("Password")).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Username" })).toHaveValue("Fixture");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("does not report an unreachable service as an invalid password", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) =>
        input === "/api/setup/login"
          ? new Response(null, { status: 503 })
          : json({ ...initialStatus(true), mode: "ready", ownerPasswordConfigured: true }),
      ),
    );
    render(<RootApp />);
    fireEvent.change(await screen.findByRole("textbox", { name: "Username" }), { target: { value: "Fixture" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "example-only" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not reach HearAlong");
    expect(screen.getByRole("textbox", { name: "Username" })).toHaveValue("Fixture");
  });

  it.each(["logout", "expiry", "account change"])("scrubs Browse state on %s", async event => {
    window.history.replaceState(null, "", "/?server=demo&primary=fr&q=Private+title#account");
    let expired = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input, window.location.origin);
        if (url.pathname === "/api/setup/status")
          return json({
            ...initialStatus(expired && event !== "account change"),
            mode: "ready",
            ownerPasswordConfigured: true,
            ...(expired && event !== "account change"
              ? {}
              : { account: { id: expired ? "second" : "owner", username: "Owner", role: "admin", owner: !expired } }),
          });
        if (url.pathname === "/api/auth/logout") {
          expired = true;
          return new Response(null, { status: 204 });
        }
        if (url.pathname.endsWith("/history") || url.pathname.endsWith("/notifications")) return json([]);
        return json({});
      }),
    );
    render(<RootApp />);
    const sessions = await screen.findByRole("region", { name: "Sessions" });
    if (event === "logout") fireEvent.click(within(sessions).getByRole("button", { name: "Sign out" }));
    else {
      expired = true;
      window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));
    }
    await waitFor(() => expect(window.location.search).toBe("?server=demo"));
    if (event !== "account change") expect(await screen.findByRole("button", { name: "Sign in" })).toBeVisible();
  });

  it("saves and resets playback preferences in place on My account", async () => {
    window.history.replaceState(null, "", "/#account");
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      if (input === "/api/setup/status")
        return json({
          ...initialStatus(),
          mode: "ready",
          ownerPasswordConfigured: true,
          account: { id: "owner", username: "Owner", role: "admin", owner: true },
        });
      if (input === "/api/preferences/playback") return json(JSON.parse(String(init?.body)));
      if (input === "/api/library?limit=1")
        return json({ primaryLanguages: [{ value: "uk" }], companionLanguages: [{ value: "cy" }], scanning: false });
      if (input === "/api/account/history" || input === "/api/activity/notifications") return json([]);
      return json({});
    });
    vi.stubGlobal("fetch", fetcher);
    render(<RootApp />);
    const language = await screen.findByLabelText("Preferred primary language");
    const companion = screen.getByRole("combobox", { name: "Preferred companion language" });
    const trackType = screen.getByRole("combobox", { name: "Preferred companion track type" });
    expect(within(language).getByRole("option", { name: "Spanish" })).toBeInTheDocument();
    expect(within(companion).getByRole("option", { name: "Spanish" })).toBeInTheDocument();
    expect(await within(companion).findByRole("option", { name: "Welsh" })).toBeInTheDocument();
    expect(within(language).getByRole("option", { name: "Ukrainian" })).toBeInTheDocument();
    const reset = screen.getByRole("button", { name: "Reset changes to playback preferences" });
    const save = screen.getByRole("button", { name: "Save playback preferences" });
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    fireEvent.change(language, { target: { value: ":custom" } });
    const code = screen.getByLabelText("Preferred primary language code");
    fireEvent.change(code, { target: { value: "cy" } });
    fireEvent.change(companion, { target: { value: "es" } });
    fireEvent.change(trackType, { target: { value: "description" } });
    fireEvent.click(screen.getByRole("radio", { name: /Ask before continuing/ }));
    fireEvent.click(reset);
    let dialog = screen.getByRole("dialog", { name: "Reset changes to playback preferences?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(code).toHaveValue("cy");
    fireEvent.click(save);
    expect(await screen.findByText("Playback preferences saved.")).toBeVisible();
    fireEvent.change(language, { target: { value: "es" } });
    fireEvent.change(companion, { target: { value: "cy" } });
    fireEvent.click(reset);
    dialog = screen.getByRole("dialog", { name: "Reset changes to playback preferences?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Reset changes" }));
    expect(screen.getByLabelText("Preferred primary language")).toHaveValue("cy");
    expect(screen.getByLabelText("Preferred companion language")).toHaveValue("es");
    expect(trackType).toHaveValue("description");
    expect(reset).toHaveFocus();
    expect(window.location.hash).toBe("#account");
    const saves = fetcher.mock.calls.filter(([url]) => url === "/api/preferences/playback");
    expect(saves).toHaveLength(1);
    expect(JSON.parse(String(saves[0]?.[1]?.body))).toMatchObject({
      primaryLanguage: "cy",
      companionLanguage: "es",
      companionTrackType: "description",
      nextEpisodeBehavior: "ask",
    });
  });

  it("keeps a listener out of admin settings and restores focus after clearing history in My account", async () => {
    window.history.replaceState(null, "", "/?settingsTab=emby#settings");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init?: RequestInit) => {
        if (input === "/api/setup/status")
          return json({
            ...initialStatus(),
            mode: "ready",
            ownerPasswordConfigured: true,
            account: { id: "listener", username: "Listener", role: "listener", owner: false },
          });
        if (input === "/api/account/history")
          return init?.method === "DELETE"
            ? new Response(null, { status: 204 })
            : json([
                {
                  itemId: "item",
                  title: "Listener history title",
                  subtitle: null,
                  listenedAt: "2026-11-29T12:00:00.000Z",
                },
              ]);
        return json({});
      }),
    );
    render(<RootApp />);
    expect(await screen.findByText("Listener history title")).toBeVisible();
    expect(screen.queryByRole("tablist", { name: "Settings" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear listening history" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear all entries" }));
    expect(await screen.findByText("No listening history yet.")).toHaveFocus();
  });

  it("configures a new installation in Settings without advancing through a wizard", async () => {
    let status = initialStatus(false);
    const complete = (step: SetupStep, next: SetupStep) => {
      status = { ...status, currentStep: next, completedSteps: [...status.completedSteps, step] };
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/status")) return json(status);
        if (url.endsWith("/security")) {
          complete("security", "emby");
          status = {
            ...status,
            ownerPasswordConfigured: true,
            account: { id: "owner", username: "Owner", role: "admin", owner: true },
          };
          return json(status);
        }
        if (url.endsWith("/media-server/test")) return json(connection);
        if (url.endsWith("/media-server") && init?.method === "POST") {
          complete("emby", "access");
          status = {
            ...status,
            draft: {
              ...status.draft,
              emby: { serverName: "Home Emby", url: "http://emby:8096", apiKeyConfigured: true },
            },
          };
          return json({ status, connection });
        }
        if (url.endsWith("/media-server/options")) return json(connection);
        if (url.endsWith("/setup/plugins"))
          return json({
            managed: true,
            policyAvailable: true,
            plugins: [
              {
                capability: "arr",
                name: "Arr Automation",
                enabled: true,
                connection: "ready",
                pluginId: "hearalong.arr",
                support: "official",
              },
            ],
          });
        if (url.endsWith("/arr-connections"))
          return json({ editable: true, canTest: true, connections: [], lastResult: null });
        if (url.endsWith("/access")) {
          complete("access", "media");
          return json(status);
        }
        if (url.endsWith("/media")) {
          complete("media", "companion-audio");
          return json({ status, mappings: [] });
        }
        if (url.endsWith("/companion-audio/status"))
          return json({
            available: true,
            configuredPairs: 0,
            ready: 7,
            reviewRequired: 0,
            errors: 0,
            lastCycle: "2026-11-23T12:00:00.000Z",
            message: "Audio preparation is healthy.",
          });
        if (url.endsWith("/activity/notifications")) return json([]);
        if (url.endsWith("/companion-audio")) {
          complete("companion-audio", "review");
          return json(status);
        }
        if (url.endsWith("/finish")) {
          complete("review", "review");
          status = { ...status, mode: "ready" };
          return json(status);
        }
        if (url.startsWith("/api/session"))
          return json({
            state: "idle",
            companionAudio: { available: false, reason: "Start primary playback.", streams: [] },
            televisionAudio: { selectedIndex: null, streams: [] },
            availableSessions: [],
          });
        throw new Error(`Unexpected request: ${url}`);
      }),
    );
    const { container } = render(<RootApp />);

    fireEvent.change(await screen.findByRole("textbox", { name: "Owner name" }), { target: { value: "Owner" } });
    expect(screen.queryByText(/Step \d+ of \d+/i)).not.toBeInTheDocument();
    const guide = screen.getByRole("link", { name: "Setup guide (opens in a new tab)" });
    expect(guide).toHaveAttribute("href", "/docs/getting-started.html");
    expect(guide).toHaveAttribute("target", "_blank");
    fireEvent.change(screen.getByLabelText("Owner password"), { target: { value: "sixteen-character-password" } });
    fireEvent.change(screen.getByLabelText("Confirm password"), { target: { value: "sixteen-character-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const connections = await screen.findByRole("tab", { name: "Media servers" });
    expect(connections).toHaveAttribute("aria-selected", "true");
    expect(connections).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Save configuration" })).not.toBeInTheDocument();
    expect(screen.getByText(/Select Add media server and enter its address/)).toBeVisible();
    expect(screen.queryByRole("table", { name: "Media server connections" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Radarr and Sonarr" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Plugins" }));
    fireEvent.click(await screen.findByRole("button", { name: "Manage Arr Automation" }));
    const addArr = await screen.findByRole("button", { name: "Add Arr integration" });
    expect(screen.queryByRole("table", { name: "Arr connections" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test all Arr connections" })).not.toBeInTheDocument();
    fireEvent.click(addArr);
    const choose = within(screen.getByRole("dialog", { name: "Add Arr integration" }));
    expect(choose.getByRole("button", { name: "Add Radarr (Movies)" })).toBeVisible();
    expect(choose.getByRole("button", { name: "Add Sonarr (TV)" })).toBeVisible();
    fireEvent.click(choose.getByRole("button", { name: "Cancel" }));
    expect(addArr).toHaveFocus();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Manage Arr Automation" })).getByRole("button", { name: "Done" }),
    );
    fireEvent.click(connections);
    fireEvent.click(await screen.findByRole("button", { name: "Add media server" }));
    const editor = screen.getByRole("dialog", { name: "Add media server" });
    fireEvent.change(screen.getByLabelText("Emby server URL"), { target: { value: "http://emby:8096" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "api-key" } });
    fireEvent.click(within(editor).getByRole("button", { name: "Save changes" }));

    fireEvent.click(await screen.findByRole("button", { name: "Manage Home Emby (Emby)" }));
    expect(connections).toHaveAttribute("aria-selected", "true");
    const profiles = await screen.findByRole("button", { name: "Profiles and devices" });
    if (profiles.getAttribute("aria-expanded") === "false") fireEvent.click(profiles);
    const owner = await screen.findByRole("radio", { name: "Owner" });
    await waitFor(() => expect(owner).toBeChecked());
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    fireEvent.click(profiles);
    fireEvent.click(screen.getByRole("button", { name: "Primary media folders" }));
    const path = await screen.findByRole("textbox", { name: "Path reported by Emby" });
    expect(path).toHaveValue("/mnt/Movies");
    const pathsForm = path.closest("form");
    expect(pathsForm).not.toBeNull();
    fireEvent.click(within(pathsForm!).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Media paths saved for this Emby server.");
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Manage Home Emby (Emby)" })).getByRole("button", { name: "Done" }),
    );

    const audio = screen.getByRole("tab", { name: "Companion audio" });
    fireEvent.click(audio);
    expect(await screen.findByRole("checkbox", { name: "Tracks in my media files" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save audio sources" }));
    const saveConfiguration = await screen.findByRole("button", { name: "Save configuration" });
    await waitFor(() => expect(saveConfiguration).not.toHaveAttribute("aria-disabled"));
    expect(audio).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
    fireEvent.click(saveConfiguration);
    expect(await screen.findByRole("link", { name: "Now playing" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Now playing" })).toHaveFocus();
  });
});
