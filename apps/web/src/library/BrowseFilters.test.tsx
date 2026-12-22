import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BrowsePage } from "./BrowsePage.js";
import { library, preferences, openFilters, registerBrowseFixture } from "./browseFixture.js";

describe("Browse Filters", () => {
  registerBrowseFixture();

  it("uses account-specific listener filters without changing saved playback or exposing refresh", async () => {
    window.history.replaceState(null, "", "/?primary=fr&companion=missing&q=another-account#browse");
    const fetcher = vi.fn(async (_input: string | URL | Request) => Response.json(library));
    vi.stubGlobal("fetch", fetcher);
    const view = (id: string) => (
      <BrowsePage
        key={id}
        listenerId={id}
        preferences={preferences}
        onNowPlaying={() => undefined}
        onOpenSettings={() => undefined}
      />
    );
    const { rerender } = render(view("listener-one"));
    await screen.findByText("Ready movie");
    expect(screen.queryByRole("button", { name: "Refresh library" })).not.toBeInTheDocument();
    openFilters();
    expect(screen.getByRole("combobox", { name: "Primary language" })).toHaveValue("en");
    expect(screen.getByRole("combobox", { name: "Search library" })).toHaveValue("");
    expect(String(fetcher.mock.calls[0]?.[0])).toContain("primaryLanguage=en");
    fireEvent.change(screen.getByRole("combobox", { name: "Primary language" }), { target: { value: "es" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Companion track type" }), {
      target: { value: "description" },
    });
    await waitFor(() =>
      expect(fetcher.mock.calls.some(([url]) => String(url).includes("primaryLanguage=es&trackType=description"))).toBe(
        true,
      ),
    );
    expect(fetcher.mock.calls.every(([url]) => String(url).startsWith("/api/library?"))).toBe(true);
    rerender(view("listener-two"));
    await screen.findByText("Ready movie");
    openFilters();
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveValue("any");
    rerender(view("listener-one"));
    await screen.findByText("Ready movie");
    openFilters();
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveValue("description");
  });

  it("applies Browse filters without changing the account language preference", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        requests.push(`${init?.method ?? "GET"} ${url} ${String(init?.body ?? "")}`);
        const filtered = url.includes("companion=missing")
          ? { ...library, total: 1, mediaTypeCounts: { movies: 1, episodes: 0 }, items: [library.items[1]] }
          : library;
        return new Response(JSON.stringify(filtered), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const view = (
      <BrowsePage
        preferences={{
          primaryLanguage: "eng",
          companionLanguage: "es",
          companionTrackType: "description",
          nextEpisodeBehavior: "always",
        }}
        onNowPlaying={() => undefined}
        onOpenSettings={() => undefined}
      />
    );
    const firstView = render(view);
    await screen.findByText("Ready movie");

    openFilters();
    const companion = screen.getByRole("combobox", { name: "Companion language" });
    expect(companion).toHaveValue("es");
    expect(screen.getByRole("combobox", { name: "Primary language" })).toHaveValue("en");
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveValue("description");
    expect(requests[0]).toContain("primaryLanguage=en&companion=es&trackType=description");
    companion.focus();
    fireEvent.change(companion, { target: { value: "missing" } });
    await waitFor(() => expect(screen.queryByText("Ready movie")).not.toBeInTheDocument());
    expect(screen.getByText("Missing movie")).toBeInTheDocument();
    expect(screen.getByText("No companion audio")).toBeInTheDocument();
    expect(window.location.search).toContain("companion=missing");
    expect(companion).toHaveFocus();
    expect(screen.getByRole("button", { name: "Skip to results" })).toBeInTheDocument();
    expect(screen.getByText("1 title: 1 movie and 0 TV episodes.")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "Primary language" }), { target: { value: "es" } });
    await waitFor(() => expect(requests.some(value => value.includes("primaryLanguage=es"))).toBe(true));
    expect(requests.every(value => value.startsWith("GET /api/library?"))).toBe(true);
    fireEvent.change(companion, { target: { value: "any" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Companion track type" }), { target: { value: "any" } });
    expect(window.location.search).toContain("companion=any");
    expect(window.location.search).toContain("trackType=any");
    firstView.unmount();
    render(view);
    await screen.findByText("Ready movie");
    openFilters();
    expect(screen.getByRole("combobox", { name: "Companion language" })).toHaveValue("any");
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveValue("any");
    const reset = screen.getByRole("button", { name: "Use account defaults" });
    reset.focus();
    fireEvent.click(reset);
    expect(reset).toHaveFocus();
    expect(window.location.search).toBe("");
    expect(screen.getByRole("combobox", { name: "Primary language" })).toHaveValue("en");
    expect(screen.getByRole("combobox", { name: "Companion language" })).toHaveValue("es");
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveValue("description");
    expect(requests.every(value => value.startsWith("GET /api/library?"))).toBe(true);
  });

  it.each(["standard", "description"] as const)(
    "shares effective %s language filters but not search or unrelated URL parameters",
    async kind => {
      window.history.replaceState(null, "", "/?campaign=fixture&server=fixture-server&q=PersonalSearch#browse");
      const fetcher = vi.fn(async (_input: string) => Response.json(library));
      vi.stubGlobal("fetch", fetcher);
      const current = render(
        <BrowsePage
          preferences={{ ...preferences, primaryLanguage: "en", companionLanguage: "es", companionTrackType: kind }}
          onNowPlaying={() => undefined}
          onOpenSettings={() => undefined}
        />,
      );
      await screen.findByRole("heading", { name: "Ready movie" });
      fireEvent.click(screen.getByText("Library actions"));
      fireEvent.click(screen.getByRole("button", { name: "Copy Browse link" }));
      const url = new URL(screen.getByRole<HTMLInputElement>("textbox", { name: "Browse link" }).value);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        server: "fixture-server",
        primary: "en",
        companion: "es",
        trackType: kind,
        media: "all",
      });
      current.unmount();
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      render(
        <BrowsePage
          preferences={{ ...preferences, primaryLanguage: "fr", companionLanguage: "de" }}
          onNowPlaying={() => undefined}
          onOpenSettings={() => undefined}
        />,
      );
      await screen.findByRole("heading", { name: "Ready movie" });
      const received = new URL(fetcher.mock.calls.at(-1)![0], window.location.origin).searchParams;
      expect([received.get("primaryLanguage"), received.get("companion"), received.get("trackType")]).toEqual([
        "en",
        "es",
        kind,
      ]);
      expect(received.get("search")).toBeNull();
    },
  );

  it.each([false, true])(
    "announces the final page without stealing focus when the reader moves (moved=%s)",
    async moved => {
      let resolve!: (response: Response) => void;
      const next = new Promise<Response>(done => {
        resolve = done;
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string) =>
          input.includes("offset=1")
            ? next
            : Response.json({ ...library, total: 2, items: [library.items[0]], hasMore: true }),
        ),
      );
      render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
      const more = await screen.findByRole("button", { name: "Load more (1 of 2)" });
      more.focus();
      fireEvent.click(more);
      if (moved) screen.getByRole("combobox", { name: "Search library" }).focus();
      resolve(Response.json({ ...library, total: 2, items: [library.items[1]], hasMore: false }));
      expect(await screen.findByText("Loaded 1 more title. All results are shown.")).toHaveAttribute("role", "status");
      expect(
        moved
          ? screen.getByRole("combobox", { name: "Search library" })
          : screen.getByRole("heading", { name: "Missing movie" }),
      ).toHaveFocus();
    },
  );

  it("restores filters from the URL and offers an explicit results focus target", async () => {
    window.history.replaceState(null, "", "/?primary=en&trackType=description&media=movie&q=Ready#browse");
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        requests.push(String(input));
        return new Response(
          JSON.stringify({
            ...library,
            total: 1,
            mediaTypeCounts: { movies: 1, episodes: 0 },
            items: [library.items[0]],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }),
    );
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);

    await screen.findByRole("heading", { name: "Ready movie" });
    expect(screen.getByText("Active filters: TV: English · Audio description · Movies")).toBeVisible();
    openFilters();
    expect(screen.getByRole("combobox", { name: "Primary language" })).toHaveValue("en");
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveValue("description");
    expect(screen.getByRole("radio", { name: "Movies" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Search library" })).toHaveValue("Ready");
    expect(
      requests.some(
        url =>
          url.includes("primaryLanguage=en") &&
          url.includes("trackType=description") &&
          url.includes("mediaType=movie") &&
          url.includes("search=Ready"),
      ),
    ).toBe(true);

    fireEvent.change(screen.getByRole("combobox", { name: "Companion language" }), { target: { value: "en" } });
    await waitFor(() => expect(requests.some(url => url.includes("companion=en&trackType=description"))).toBe(true));
    const skip = await screen.findByRole("button", { name: "Skip to results" });
    fireEvent.click(skip);
    expect(screen.getByRole("heading", { name: "Library results" })).toHaveFocus();
  });
});
