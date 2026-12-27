import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SetupStatus } from "@hearalong/shared";
import { status, connection, json, renderSettings } from "./settingsTestSupport.js";
import { openSection, registerSettingsFixture } from "./adminSettingsFixture.js";

describe("Server Mapping", () => {
  registerSettingsFixture();

  it("saves the existing prepared subfolder when editing a primary folder", async () => {
    const persisted = {
      embyPath: "/library",
      containerPath: "/media/movies",
      alignedAudioGroup: "Movies",
      readable: true,
    };
    const initial = { ...status, draft: { ...status.draft, mediaPaths: [persisted] } };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async input =>
      String(input).endsWith("/media-server/options")
        ? json(connection)
        : json({ status: initial, mappings: [persisted] }),
    );
    renderSettings("media", vi.fn(), initial);
    expect(await screen.findByRole("textbox", { name: "Prepared audio subfolder (optional)" })).toHaveValue("Movies");
    fireEvent.change(screen.getByRole("textbox", { name: "Same folder inside HearAlong" }), {
      target: { value: "/media/new" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Media paths saved for this Emby server.")).toBeVisible();
    const save = fetcher.mock.calls.find(([url]) => String(url).endsWith("/setup/media"))?.[1];
    expect(JSON.parse(String(save?.body))).toEqual({
      mappings: [{ embyPath: "/library", containerPath: "/media/new", alignedAudioGroup: "Movies" }],
    });
  });

  it("edits another server's folders inside Manage without changing the selected server or adding a Library editor", async () => {
    const jellyfin = "a1000000-1000-4000-8000-100000000001";
    const rows = [
      { id: "default", name: "Test Emby", provider: "emby", url: "http://emby.test", ready: true },
      {
        id: jellyfin,
        name: "Second library",
        provider: "jellyfin",
        url: "http://jellyfin.test",
        ready: false,
        nextStep: "media",
      },
    ] as const;
    const initial: SetupStatus = { ...status, mediaServers: [...rows] };
    const scoped: SetupStatus = {
      ...initial,
      draft: {
        ...initial.draft,
        emby: { provider: "jellyfin", serverName: "Second library", url: rows[1].url, apiKeyConfigured: true },
        mediaPaths: [],
      },
    };
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      expect(url.searchParams.get("server")).toBe(jellyfin);
      if (url.pathname.endsWith("/status")) return json(scoped);
      if (url.pathname.endsWith("/options"))
        return json({ ...connection, libraries: [{ name: "Films", paths: ["/jellyfin/films"] }] });
      expect(url.pathname).toBe("/api/setup/media");
      const { mappings } = JSON.parse(String(init?.body));
      return json({
        mappings,
        status: { ...scoped, mediaServers: [rows[0], { ...rows[1], ready: true, nextStep: undefined }] },
      });
    });
    renderSettings("library", vi.fn(), initial);
    expect(screen.queryByRole("button", { name: "Primary media folders" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Media servers" }));
    expect(screen.getByText("Needs folder mapping")).toBeVisible();
    const manage = screen.getByRole("button", { name: "Manage Second library (Jellyfin)" });
    fireEvent.click(manage);
    const dialog = screen.getByRole("dialog", { name: "Manage Second library (Jellyfin)" });
    const folder = await within(dialog).findByRole("textbox", { name: "Path reported by Jellyfin" });
    expect(within(dialog).queryByRole("link", { name: "HearAlong account access" })).toBeNull();
    expect(folder).toHaveValue("/jellyfin/films");
    fireEvent.change(within(dialog).getByLabelText("Same folder inside HearAlong"), {
      target: { value: "/local/jellyfin" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
    expect(await within(dialog).findByText("Media paths saved for this Jellyfin server.")).toBeVisible();
    expect(within(dialog).getByRole("link", { name: "HearAlong account access" })).toHaveAttribute(
      "href",
      expect.stringContaining("settingsTab=accounts"),
    );
    expect(location.search).not.toContain("server=");
    expect(screen.getByText("Selected media server: Test Emby (Emby)")).toBeVisible();
    fireEvent.click(within(dialog).getByRole("button", { name: "Done" }));
    expect(manage).toHaveFocus();
  });

  it.each(["completed", "pending"])("invalidates a %s test when the saved key changes at the same URL", async state => {
    let finishOldTest!: (response: Response) => void;
    const oldTest = new Promise<Response>(resolve => {
      finishOldTest = resolve;
    });
    let batchSignal: AbortSignal | null | undefined;
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const route = String(input);
      if (route === "/api/setup/media-server/options?server=default") {
        batchSignal = init?.signal;
        return state === "pending" ? oldTest : json(connection);
      }
      if (route === "/api/setup/media-server/options") return json(connection);
      expect(route).toBe("/api/setup/media-server");
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toMatchObject({ apiKey: "fixture-replacement", url: "http://emby.test" });
      return json({ status, connection });
    });
    renderSettings("emby", vi.fn(), status, false);
    fireEvent.click(screen.getByRole("button", { name: "Test all media servers" }));
    if (state === "completed") await screen.findByText("Test Emby (Emby): Connection verified.");
    else expect(await screen.findByText("Testing Test Emby (Emby)…")).toBeVisible();

    const manage = screen.getByRole("button", { name: "Manage Test Emby (Emby)" });
    fireEvent.click(manage);
    openSection("Connection");
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "fixture-replacement" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    if (state === "pending") {
      await waitFor(() => expect(batchSignal?.aborted).toBe(true));
      await act(async () => finishOldTest(json(connection)));
    } else
      await waitFor(() => expect(screen.queryByText("Test Emby (Emby): Connection verified.")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(manage).toHaveFocus();
    expect(screen.queryByText("Test Emby (Emby): Connection verified.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Test all media servers" })).not.toHaveAttribute("aria-disabled");
  });
});
