import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { describe, expect, it, vi } from "vitest";
import { BrowsePage } from "./BrowsePage.js";
import { LibraryCards } from "./LibraryCard.js";
import { library, preferences, openFilters, registerBrowseFixture } from "./browseFixture.js";

describe("Browse library", () => {
  registerBrowseFixture();

  it("identifies only matching TV versions and distinguishes tracks with the same index", () => {
    const movie = library.items[0]!;
    const track = movie.companionTracks[0]!;
    const companionTracks = [
      { ...track, edition: 0, label: "English", audioDescription: false },
      {
        ...track,
        edition: 1,
        language: "es",
        languageLabel: "Spanish",
        label: "Spanish description",
        durationSeconds: 6_150,
      },
    ];
    const { rerender } = render(
      <LibraryCards
        items={[{ ...movie, companionTracks }]}
        showArtwork={false}
        companionFilter="es"
        trackType="description"
      />,
    );
    const hint = screen.getByText(/Match the runtime/);
    expect(hint.textContent).toContain("Version 2 (102 min 30 sec)");
    expect(hint.textContent).not.toContain("Version 1");
    expect(screen.getByText(/^Version 1 ·/).textContent).toContain("English");
    expect(screen.getByText(/^Version 2 .* ·/).textContent).toContain("Spanish");
    rerender(
      <LibraryCards
        items={[{ ...movie, companionTracks }]}
        showArtwork={false}
        companionFilter="any"
        trackType="any"
      />,
    );
    expect(screen.getByText("Spanish audio description")).toBeVisible();
    expect(screen.getByText(/Match the runtime/).textContent).not.toContain("Version 1");
    rerender(<LibraryCards items={[movie]} showArtwork={false} companionFilter="en" trackType="description" />);
    expect(screen.queryByText(/Match the runtime/)).toBeNull();
  });

  it("keeps colliding provider IDs and companion disclosures independently named", async () => {
    const example = library.items[0]!;
    const companionTracks = [
      ...example.companionTracks,
      { ...example.companionTracks[0]!, index: 2, label: "Commentary", audioDescription: false },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          ...library,
          items: [
            { ...example, companionTracks, id: "source:one", title: "First" },
            { ...example, companionTracks, id: "source-one", title: "Second" },
            { ...library.items[2], companionTracks },
          ],
        }),
      ),
    );
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    fireEvent.click(await screen.findByText("Lioness"));
    expect(screen.getByRole("heading", { name: "Movies", level: 3 })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Lioness · Season 3", level: 4 })).toBeVisible();
    const names = ["First", "Second", "Lioness · S03E01 · New Orders"];
    const headings = names.map((name, index) => screen.getByRole("heading", { name, level: index === 2 ? 5 : 4 }));
    expect(new Set(headings.map(heading => heading.id)).size).toBe(3);
    for (const name of names) {
      const article = screen.getByRole("article", { name });
      expect(article.querySelector("summary")).toHaveAccessibleName(`All companion tracks (2) ${name}`);
    }
  });

  it.each([true, false])(
    "describes a stale availability check and offers refresh only to admins (admin=%s)",
    async admin => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ ...library, availabilityStale: true, lastVerifiedAt: library.lastScanAt })),
      );
      render(
        <BrowsePage
          listenerId={admin ? undefined : "reader"}
          preferences={preferences}
          onNowPlaying={() => undefined}
          onOpenSettings={() => undefined}
        />,
      );
      expect(await screen.findByText(/Last verified/)).toBeVisible();
      expect(Boolean(screen.queryByRole("button", { name: "Refresh now" }))).toBe(admin);
    },
  );

  it("shows titles with the preferred primary language, including missing companion audio", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify(library), { status: 200, headers: { "Content-Type": "application/json" } }),
      ),
    );
    const { container } = render(
      <BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />,
    );

    expect(await screen.findByRole("heading", { name: "Browse your library" })).toBeInTheDocument();
    expect(screen.queryByText(`Version ${__APP_VERSION__}`)).not.toBeInTheDocument();
    expect(screen.getByText("Ready movie")).toBeInTheDocument();
    expect(screen.getByText("Missing movie")).toBeInTheDocument();
    expect(screen.getByText("No companion audio")).toBeInTheDocument();
    expect(screen.getByText("Lioness")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Ready movie" })).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Missing movie" })).toBeInTheDocument();
    expect(screen.queryByText("English EAC3 5.1")).not.toBeInTheDocument();
    expect(screen.queryByText("English AAC")).not.toBeInTheDocument();
    expect(screen.getByText("1 episode · 1 season")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Filters/ })).toHaveAttribute("aria-expanded", "false");
    openFilters();
    expect(screen.getByRole("radio", { name: "All" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Movies" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "TV shows" })).toBeInTheDocument();
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("shows distinct ungrouped episodes and returns focus to results when closing filters", async () => {
    const episode = library.items[2]!;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          ...library,
          items: [
            { ...episode, seriesId: null },
            { ...episode, id: "emby:episode-second", seriesId: null, episodeNumber: 2, title: "New Destination" },
          ],
        }),
      ),
    );
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    expect(await screen.findByRole("heading", { name: "Lioness · S03E01 · New Orders" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Lioness · S03E02 · New Destination" })).toBeVisible();
    openFilters();
    fireEvent.click(screen.getByRole("button", { name: "Show results" }));
    expect(screen.getByRole("button", { name: /^Filters/ })).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Library results" })).toHaveFocus());
    expect(screen.getByRole("heading", { name: "Library results" })).toHaveAccessibleDescription("3 titles");
  });

  it("reloads filtered results when a manual library refresh finishes", async () => {
    const televisionOnly = {
      ...library,
      total: 1,
      mediaTypeCounts: { movies: 0, episodes: 1 },
      items: [library.items[2]],
    };
    let refreshRequested = false;
    let refreshedBrowseCount = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/library/refresh" && init?.method === "POST") {
          refreshRequested = true;
          return new Response(JSON.stringify({ status: "scanning" }), {
            status: 202,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "/api/library/scan-status") {
          return Response.json({ scanning: false, lastScanAt: library.lastScanAt, lastFailureAt: null });
        }
        if (refreshRequested) refreshedBrowseCount += 1;
        const result = refreshRequested ? library : televisionOnly;
        return new Response(JSON.stringify(result), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    await screen.findByText("Lioness");
    expect(screen.queryByText("Ready movie")).not.toBeInTheDocument();

    fireEvent.click(screen.getByText("Library actions"));
    const refresh = screen.getByRole("button", { name: "Refresh library" });
    refresh.focus();
    fireEvent.click(refresh);

    expect(await screen.findByText("Library refresh started.")).toBeVisible();
    expect(refresh).toHaveAttribute("aria-disabled", "true");
    expect(refresh).toHaveFocus();
    expect(await screen.findByText("Library refresh completed.")).toBeVisible();
    expect(await screen.findByText("Ready movie")).toBeInTheDocument();
    expect(refresh).toHaveFocus();
    expect(refreshedBrowseCount).toBeGreaterThan(0);
  });

  it("announces a failed library scan rather than reporting completion", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input === "/api/library/refresh") return Response.json({ status: "scanning" }, { status: 202 });
        if (input === "/api/library/scan-status")
          return Response.json({
            scanning: false,
            lastScanAt: library.lastScanAt,
            lastFailureAt: "2026-11-24T00:00:00.000Z",
          });
        return Response.json(library);
      }),
    );
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    await screen.findByText("Ready movie");
    fireEvent.click(screen.getByText("Library actions"));
    fireEvent.click(screen.getByRole("button", { name: "Refresh library" }));
    expect(await screen.findByText("Library refresh failed. Try again.")).toHaveAttribute("class", "field-hint");
    expect(screen.queryByText("Library refresh completed.")).not.toBeInTheDocument();
  });

  it("recovers from an empty language combination without changing account, search, or content type", async () => {
    window.history.replaceState(null, "", "/?media=movie&q=Ready#browse");
    let expectedSearch: string | null = "Ready";
    const fetcher = vi.fn(async (input: string, init?: RequestInit) => {
      expect(init?.method ?? "GET").toBe("GET");
      const query = new URL(input, location.origin).searchParams;
      expect(query.get("search")).toBe(expectedSearch);
      expect(query.get("mediaType")).toBe("movie");
      if (query.get("primaryLanguage") === "*") {
        expect(query.has("companion")).toBe(false);
        expect(query.has("trackType")).toBe(false);
        return Response.json({
          ...library,
          total: 1,
          mediaTypeCounts: { movies: 1, episodes: 0 },
          items: [library.items[0]],
        });
      }
      expect(query.get("primaryLanguage")).toBe("es");
      expect(query.get("companion")).toBe("en");
      expect(query.get("trackType")).toBe("description");
      return Response.json({ ...library, total: 0, mediaTypeCounts: { movies: 0, episodes: 0 }, items: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    const view = (
      <BrowsePage
        preferences={{
          primaryLanguage: "es",
          companionLanguage: "en",
          companionTrackType: "description",
          nextEpisodeBehavior: "always",
        }}
        onNowPlaying={() => undefined}
        onOpenSettings={() => undefined}
      />
    );
    const mounted = render(view);
    fireEvent.click(await screen.findByRole("button", { name: "Show all languages" }));
    expect(screen.getByRole("heading", { name: "Library results" })).toHaveFocus();
    expect(await screen.findByRole("heading", { name: "Ready movie" })).toBeVisible();
    expect(screen.getByText("1 title: 1 movie and 0 TV episodes.")).toHaveAttribute("role", "status");
    expect(screen.getByRole("combobox", { name: "Search library" })).toHaveValue("Ready");
    expect(window.location.search).not.toContain("q=");
    fireEvent.click(screen.getByText("Library actions"));
    fireEvent.click(screen.getByRole("button", { name: "Copy Browse link" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Browse link" }).value).not.toContain("q=");
    fireEvent.click(screen.getByRole("checkbox", { name: "Include my search text" }));
    expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Browse link" }).value).toContain("q=Ready");
    mounted.unmount();
    expectedSearch = null;
    render(view);
    expect(await screen.findByRole("heading", { name: "Ready movie" })).toBeVisible();
    openFilters();
    expect(screen.getByRole("combobox", { name: "Primary language" })).toHaveDisplayValue("Any language");
    expect(screen.getByRole("combobox", { name: "Companion language" })).toHaveDisplayValue("Any language");
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveDisplayValue("Any type");
    expect(screen.getByRole("combobox", { name: "Search library" })).toHaveValue("");
    expect(screen.getByRole("radio", { name: "Movies" })).toBeChecked();
  });
});
