import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ArrConnectionSettings } from "@hearalong/shared";
import { json, renderSettings } from "./settingsTestSupport.js";
import { openSection, openArrSettings, registerSettingsFixture } from "./adminSettingsFixture.js";

describe("Arr Connections", () => {
  registerSettingsFixture();

  it("saves independent inventory flags without putting operations in Settings", async () => {
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (input === "/api/setup/arr-connections") return json({ editable: false, connections: [], lastResult: null });
      if (init?.method === "PUT") return json({ ongoing: true, backfill: false });
      return json({
        configured: true,
        available: true,
        options: { ongoing: false, backfill: false },
        findings: [{ identity: "tmdb:123", state: "missing" }],
        next: null,
      });
    });
    renderSettings();
    fireEvent.click(screen.getByRole("tab", { name: "Plugins" }));
    await openArrSettings();
    openSection("Read-only companion inventory");
    const panel = screen.getByRole("dialog", { name: "Manage Arr Automation" });
    const ongoing = await within(panel).findByRole("checkbox", { name: "Monitor ongoing" });
    const backfill = within(panel).getByRole("checkbox", { name: "Backfill" });
    expect(ongoing).not.toBeChecked();
    expect(backfill).not.toBeChecked();
    fireEvent.click(ongoing);
    fireEvent.click(within(panel).getByRole("button", { name: "Save inventory options" }));
    expect(await within(panel).findByText("Inventory options saved. No searches were started.")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith(
      "/api/setup/companion-inventory",
      expect.objectContaining({
        method: "PUT",
        body: '{"ongoing":true,"backfill":false}',
      }),
    );
    expect(within(panel).queryByText("tmdb:123: Monitored but missing a companion file")).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "View inventory findings" })).not.toBeInTheDocument();
  });

  it("adds Sonarr without replacing Radarr and waits for controller verification", async () => {
    const radarr: ArrConnectionSettings["connections"] = [
      { role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" },
      { role: "ad_radarr", endpoint: "http://radarr-companion:7878", libraryRoot: "/movies" },
    ];
    let state: ArrConnectionSettings = { editable: true, connections: radarr, lastResult: null };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/arr-connections")) return json({ configured: false, options: {}, findings: [] });
      if (init?.method === "PUT") return json({ revision: "pending" }, 202);
      return json(state);
    });
    renderSettings("arr-integration");
    await openArrSettings();
    const add = await screen.findByRole("button", { name: "Add Arr integration" });
    expect(screen.queryByRole("rowheader", { name: "Sonarr" })).not.toBeInTheDocument();
    fireEvent.click(add);
    const choose = within(screen.getByRole("dialog", { name: "Add Arr integration" }));
    expect(choose.queryByRole("button", { name: "Add Radarr (Movies)" })).not.toBeInTheDocument();
    fireEvent.click(choose.getByRole("button", { name: "Add Sonarr (TV)" }));
    const dialog = screen.getByRole("dialog", { name: "Add Sonarr (TV)" });
    const form = within(dialog);
    expect(form.getByRole("heading", { name: "Add Sonarr (TV)" })).toHaveFocus();
    const reset = form.getByRole("button", { name: "Reset changes to Sonarr connections" });
    const root = form.getByLabelText("Primary Sonarr library root inside this instance");
    fireEvent.change(root, { target: { value: "/unsaved" } });
    fireEvent.click(reset);
    const confirm = () => within(screen.getByRole("dialog", { name: "Reset changes to Sonarr connections?" }));
    fireEvent.click(confirm().getByRole("button", { name: "Cancel" }));
    expect(root).toHaveValue("/unsaved");
    expect(reset).toHaveFocus();
    fireEvent.click(reset);
    fireEvent.click(confirm().getByRole("button", { name: "Reset changes" }));
    expect(root).toHaveValue("");
    expect(reset).toHaveFocus();
    expect(fetcher.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
    const fixtureCredential = "fixture".padEnd(24, "0");
    for (const [label, service] of [
      ["Primary Sonarr", "sonarr"],
      ["Companion Sonarr", "sonarr-companion"],
    ] as const) {
      fireEvent.change(within(dialog).getByLabelText(`${label} URL`), { target: { value: `http://${service}:8989` } });
      fireEvent.change(within(dialog).getByLabelText(`${label} library root inside this instance`), {
        target: { value: "/series" },
      });
      fireEvent.change(within(dialog).getByLabelText(`${label} API key`), { target: { value: fixtureCredential } });
    }
    const save = form.getByRole("button", { name: "Save changes" });
    fireEvent.click(save);
    expect(await form.findByText("Arr connections queued for verification. No searches were started.")).toBeVisible();
    expect(save).toHaveAttribute("aria-disabled", "true");
    expect(form.getByLabelText("Primary Sonarr API key")).toHaveValue("");
    const write = fetcher.mock.calls.find(
      ([input, init]) => String(input).endsWith("/arr-connections") && init?.method === "PUT",
    );
    expect(JSON.parse(String(write?.[1]?.body))).toEqual({
      kind: "sonarr",
      expectedRevision: null,
      roles: {
        primary_sonarr: { endpoint: "http://sonarr:8989", libraryRoot: "/series", key: fixtureCredential },
        ad_sonarr: { endpoint: "http://sonarr-companion:8989", libraryRoot: "/series", key: fixtureCredential },
      },
    });
    state = {
      ...state,
      lastResult: { revision: "pending", result: "applied" },
      connections: [
        ...radarr,
        { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" },
        { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/series" },
      ],
    };
    fireEvent.click(form.getByRole("button", { name: "Refresh connection status" }));
    expect(await form.findByText("Arr connections verified and saved.")).toBeVisible();
    expect(root).toHaveValue("/series");
    fireEvent.change(root, { target: { value: "/updated" } });
    fireEvent.click(save);
    expect(await form.findByText("Arr connections queued for verification. No searches were started.")).toBeVisible();
    const latest = fetcher.mock.calls.filter(([, init]) => init?.method === "PUT").at(-1)?.[1];
    expect(JSON.parse(String(latest?.body))).toMatchObject({ kind: "sonarr", expectedRevision: "pending" });
    fireEvent.click(form.getByRole("button", { name: "Done" }));
    const manage = screen.getByRole("button", { name: "Manage Sonarr (TV)" });
    await waitFor(() => expect(manage).toHaveFocus());
    expect(screen.queryByRole("button", { name: "Add Arr integration" })).not.toBeInTheDocument();
    const radarrRow = screen.getByRole("row", { name: /Radarr Movies/ });
    expect(within(radarrRow).getByRole("cell", { name: "Configured" })).toBeVisible();
    expect(within(radarrRow).getByRole("cell", { name: "http://radarr:7878" })).toBeVisible();
    expect(within(radarrRow).getByRole("cell", { name: "http://radarr-companion:7878" })).toBeVisible();
  });

  it("tests saved Arr pairs sequentially without submitting keys or a settings update", async () => {
    const connections: ArrConnectionSettings["connections"] = [
      { role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" },
      { role: "ad_radarr", endpoint: "http://radarr-companion:7878", libraryRoot: "/staging" },
      { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" },
      { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/staging" },
    ];
    const fetcher = vi.mocked(fetch);
    let release = (_reply: Response) => {};
    const radarr = new Promise<Response>(resolve => {
      release = resolve;
    });
    fetcher.mockImplementation(async (input, init) => {
      const path = new URL(String(input), location.origin).pathname;
      if (path.endsWith("/arr-connections"))
        return json({ editable: true, canTest: true, connections, lastResult: null });
      if (!path.endsWith("/arr-connections/test")) return json({ configured: false, options: {}, findings: [] });
      if (JSON.parse(String(init?.body)).kind === "radarr") return radarr;
      return json({
        results: [
          { role: "primary_sonarr", status: "passed" },
          { role: "ad_sonarr", status: "authentication" },
        ],
      });
    });
    renderSettings("arr-integration");
    await openArrSettings();
    const button = await screen.findByRole("button", { name: "Test all Arr connections" });
    button.focus();
    fireEvent.click(button);
    await screen.findByText("Testing Radarr…");
    expect(button).toHaveAttribute("aria-disabled", "true");
    const probes = () => fetcher.mock.calls.filter(([, init]) => init?.method);
    fireEvent.click(button);
    expect(probes()).toHaveLength(1);
    release(json({ error: "Controller unavailable." }, 409));
    expect(await screen.findByText("Radarr: Could not verify. Controller unavailable.")).toBeVisible();
    expect(screen.getByText("Companion Sonarr: The application did not accept the API key.")).toBeVisible();
    expect(button).toHaveFocus();
    expect(probes().map(([path, init]) => [path, init?.method, JSON.parse(String(init?.body))])).toEqual([
      [
        "/api/setup/arr-connections/test",
        "POST",
        {
          kind: "radarr",
          roles: {
            primary_radarr: { endpoint: connections[0]?.endpoint, libraryRoot: "/movies", key: "" },
            ad_radarr: { endpoint: connections[1]?.endpoint, libraryRoot: "/staging", key: "" },
          },
        },
      ],
      [
        "/api/setup/arr-connections/test",
        "POST",
        {
          kind: "sonarr",
          roles: {
            primary_sonarr: { endpoint: connections[2]?.endpoint, libraryRoot: "/series", key: "" },
            ad_sonarr: { endpoint: connections[3]?.endpoint, libraryRoot: "/staging", key: "" },
          },
        },
      ],
    ]);
  });

  it("shows connection details but no key editor when the Arr controller is unavailable", async () => {
    vi.mocked(fetch).mockImplementation(async input =>
      String(input).endsWith("/arr-connections")
        ? json({
            editable: false,
            lastResult: null,
            connections: [{ role: "primary_radarr", endpoint: "http://radarr:7878", libraryRoot: "/movies" }],
          })
        : json({ configured: false, options: {}, findings: [] }),
    );
    renderSettings("arr-integration");
    await openArrSettings();
    const manage = await screen.findByRole("button", { name: "Manage Radarr (Movies)" });
    const table = within(screen.getByRole("table", { name: "Arr connections" }));
    expect(screen.queryByRole("button", { name: "Test all Arr connections" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add Arr integration" })).toHaveAttribute("aria-disabled", "true");
    expect(table.getByRole("columnheader", { name: "Primary URL" })).toBeVisible();
    expect(table.getByRole("columnheader", { name: "Companion URL" })).toBeVisible();
    const radarr = within(table.getByRole("row", { name: /Radarr Movies/ }));
    expect(radarr.getByRole("cell", { name: "Not set" })).toBeVisible();
    expect(screen.getByText("Needs companion connection")).toBeVisible();
    fireEvent.click(manage);
    const dialog = within(screen.getByRole("dialog", { name: "Manage Radarr (Movies)" }));
    expect(dialog.getByText("http://radarr:7878 · Library root: /movies")).toBeVisible();
    expect(dialog.queryByLabelText(/API key/)).not.toBeInTheDocument();
    expect(dialog.queryByRole("button", { name: "Save changes" })).not.toBeInTheDocument();
    fireEvent.click(dialog.getByRole("button", { name: "Done" }));
    expect(manage).toHaveFocus();
  });

  it("does not rebase an open Arr draft when a different admin saves", async () => {
    const primary = { role: "primary_sonarr", endpoint: "http://sonarr:8989", libraryRoot: "/series" } as const;
    const companion = { role: "ad_sonarr", endpoint: "http://sonarr-companion:8989", libraryRoot: "/series" } as const;
    let state: ArrConnectionSettings = {
      editable: true,
      connections: [primary, companion],
      lastResult: { revision: "original", result: "applied" },
    };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      if (!String(input).endsWith("/arr-connections")) return json({ configured: false, options: {}, findings: [] });
      if (init?.method === "PUT") return json({ error: "Arr settings changed in another tab." }, 409);
      return json(state);
    });
    renderSettings("arr-integration");
    await openArrSettings();
    fireEvent.click(await screen.findByRole("button", { name: "Manage Sonarr (TV)" }));
    const dialog = within(screen.getByRole("dialog", { name: "Manage Sonarr (TV)" }));
    const refresh = dialog.getByRole("button", { name: "Refresh connection status" });
    const root = dialog.getByLabelText("Companion Sonarr library root inside this instance");
    fireEvent.change(root, { target: { value: "/unsaved" } });
    state = { ...state, pendingRevision: "external", pendingStage: "claimed" };
    fireEvent.click(refresh);
    expect(await dialog.findByText(/Controller is verifying the edit/)).toBeVisible();
    state = {
      editable: true,
      connections: [primary, { ...companion, libraryRoot: "/external" }],
      lastResult: { revision: "external", result: "applied" },
    };
    fireEvent.click(refresh);
    expect(await dialog.findByText("Arr connections were updated in another session.")).toBeVisible();
    expect(root).toHaveValue("/unsaved");
    fireEvent.click(dialog.getByRole("button", { name: "Save changes" }));
    expect(await dialog.findByRole("alert")).toHaveTextContent("Arr settings changed in another tab.");
    const write = fetcher.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(write?.[1]?.body))).toMatchObject({ expectedRevision: "original" });
  });

  it("announces manual Arr refresh success even when nothing changed, and reports a failed request", async () => {
    const stable = { editable: true, canTest: true, connections: [], lastResult: null };
    const fetcher = vi.mocked(fetch);
    let reply = Promise.resolve(Response.json(stable));
    fetcher.mockImplementation(async input => (String(input).endsWith("/arr-connections") ? reply : Response.json({})));
    renderSettings("arr-integration");
    await openArrSettings();
    await screen.findByText("No Arr integrations configured.");
    const refresh = screen.getByRole("button", { name: "Refresh connection status" });
    let release = (_response: Response) => {};
    reply = new Promise(resolve => {
      release = resolve;
    });
    refresh.focus();
    fireEvent.click(refresh);
    expect(screen.getByText("Refreshing connection status…")).toHaveAttribute("role", "status");
    expect(refresh).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(refresh);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/arr-connections"))).toHaveLength(2);
    release(Response.json(stable));
    expect(await screen.findByText("Connection status refreshed. The Arr controller is online.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(refresh).toHaveFocus();
    reply = Promise.resolve(Response.json({ error: "Fixture unavailable" }, { status: 503 }));
    fireEvent.click(refresh);
    expect(await screen.findByText("Could not refresh connection status. Try again.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(refresh).toHaveFocus();
  });
});
