import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LibraryResponse } from "@hearalong/shared";
import { BrowsePage } from "./BrowsePage.js";
import { createBrowseMemory, useBrowseMemory } from "./useBrowseMemory.js";

const library: LibraryResponse = {
  total: 3,
  mediaTypeCounts: { movies: 2, episodes: 1 },
  hasMore: false,
  primaryLanguage: "en",
  contentTypes: [{ value: "movie", label: "Movies" }, { value: "series", label: "TV shows" }],
  primaryLanguages: [{ value: "en", label: "English" }, { value: "es", label: "Spanish" }],
  companionLanguages: [{ value: "en", label: "English" }, { value: "es", label: "Spanish" }],
  scanning: false,
  lastScanAt: "2026-11-23T00:00:00.000Z",
  items: [
    { id: "emby:movie-ad", provider: "emby", mediaType: "movie", title: "Ready movie", seriesName: null, seasonNumber: null, episodeNumber: null,
      primaryTracks: [{ index: 1, label: "English EAC3 5.1", language: "en", languageLabel: "English", audioDescription: false }],
      companionTracks: [{ index: 0, label: "English Audio Description", language: "en", languageLabel: "English", audioDescription: true }], companionStatus: "ready" },
    { id: "emby:movie-missing", provider: "emby", mediaType: "movie", title: "Missing movie", seriesName: null, seasonNumber: null, episodeNumber: null,
      primaryTracks: [{ index: 1, label: "English AAC", language: "en", languageLabel: "English", audioDescription: false }],
      companionTracks: [], companionStatus: "missing" },
    { id: "emby:episode-ad", provider: "emby", mediaType: "episode", title: "New Orders", seriesId: "lioness", seriesName: "Lioness", seasonNumber: 3, episodeNumber: 1,
      primaryTracks: [{ index: 1, label: "English EAC3 5.1", language: "en", languageLabel: "English", audioDescription: false }],
      companionTracks: [{ index: 0, label: "English Audio Description", language: "en", languageLabel: "English", audioDescription: true }], companionStatus: "ready" },
  ],
};

const preferences = { primaryLanguage: "en", nextEpisodeBehavior: "always" } as const;

beforeEach(() => window.history.replaceState(null, "", "/#browse"));

function openFilters() { fireEvent.click(screen.getByRole("button", { name: /^Filters/ })); }

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Browse library", () => {
  it("preserves three pages and the reading anchor during scans, then discards them on a changed grant", async () => {
    vi.useFakeTimers();
    let revision = "first";
    let inserted = false;
    const fetcher = vi.fn(async (input: string) => {
      const offset = Number(new URL(input, location.origin).searchParams.get("offset"));
      const total = inserted ? 9 : 8;
      const items = Array.from({ length: 2 }, (_, index) => ({ ...library.items[0]!,
        id: revision + (offset + index), title: revision + " movie " + (offset + index) }));
      return Response.json({ ...library, items, total, scanning: true, hasMore: offset + 2 < total, scopeRevision: revision });
    });
    vi.stubGlobal("fetch", fetcher);
    await act(async () => {
      render(<BrowsePage listenerId="reader" preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    });
    for (const count of [2, 4]) await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: `Load more (${count} of 8)` }));
    });
    const middle = screen.getByRole("heading", { name: "first movie 3" });
    middle.focus();
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(middle).toHaveFocus();
    expect(screen.getAllByRole("article")).toHaveLength(6);
    inserted = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByRole("button", { name: "Show updates" })).toBeVisible();
    expect(middle).toHaveFocus();
    revision = "restricted";
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.queryByText(/first movie/)).not.toBeInTheDocument();
    expect(screen.getByText("restricted movie 0")).toBeVisible();
    expect(screen.getAllByRole("article")).toHaveLength(2);
  });

  it("keeps colliding provider IDs and companion disclosures independently named", async () => {
    const example = library.items[0]!;
    const companionTracks = [...example.companionTracks, { ...example.companionTracks[0]!, index: 2, label: "Commentary", audioDescription: false }];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...library, items: [
      { ...example, companionTracks, id: "source:one", title: "First" },
      { ...example, companionTracks, id: "source-one", title: "Second" },
      { ...library.items[2], companionTracks },
    ] })));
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

  it.each([true, false])("returns focus after refreshing stale availability only if it would be lost (moved=%s)", async moved => {
    let refreshed = false;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input === "/api/library/refresh") return Response.json({ status: "scanning" }, { status: 202 });
      if (input === "/api/library/scan-status") {
        refreshed = true;
        return Response.json({ scanning: false, lastScanAt: library.lastScanAt });
      }
      return Response.json({ ...library, availabilityStale: !refreshed });
    }));
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    const button = await screen.findByRole("button", { name: "Refresh now" });
    button.focus();
    fireEvent.click(button);
    const search = screen.getByRole("combobox", { name: "Search library" });
    if (moved) search.focus();
    await waitFor(() => expect(button).not.toBeInTheDocument(), { timeout: 2_500 });
    expect(moved ? search : screen.getByText("Library actions")).toHaveFocus();
  });

  it("does not merge an overlapping page while restoring an authorized reading window", async () => {
    const memory = createBrowseMemory("reader");
    let overlap = false;
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const more = input.includes("offset=1");
      requests.push(input);
      return Response.json({ ...library, scopeRevision: "same", total: 2, hasMore: !more,
        items: [library.items[more && !overlap ? 1 : 0]] });
    }));
    const view = <BrowsePage memory={memory} listenerId="reader" preferences={preferences}
      onNowPlaying={() => undefined} onOpenSettings={() => undefined} />;
    const initial = render(view);
    fireEvent.click(await screen.findByRole("button", { name: "Load more (1 of 2)" }));
    await screen.findByText("Missing movie");
    initial.unmount();
    overlap = true;
    requests.length = 0;
    render(view);
    await screen.findByRole("button", { name: "Load more (1 of 2)" });
    expect(screen.getAllByRole("article")).toHaveLength(1);
    expect(requests.map(input => new URL(input, location.origin).searchParams.get("offset"))).toEqual(["0", "1", "0"]);
  });

  it("restores the search, authorized pages, expanded series and focused episode, never a cached catalog", async () => {
    const memory = createBrowseMemory("fixture");
    let revision = "before";
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      requests.push(input);
      const more = input.includes("offset=1");
      return Response.json({ ...library, total: 2, scopeRevision: revision,
        items: [library.items[more ? 2 : 0]], hasMore: !more });
    }));
    const view = <BrowsePage listenerId="reader" memory={memory} preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />;
    const initial = render(view);
    await screen.findByText("Ready movie");
    fireEvent.change(screen.getByRole("combobox", { name: "Search library" }), { target: { value: "Prairie" } });
    fireEvent.click(await screen.findByRole("button", { name: "Load more (1 of 2)" }));
    fireEvent.click(await screen.findByText("Lioness"));
    const episode = screen.getByRole("heading", { name: /Lioness · S03E01/ });
    episode.focus();
    await waitFor(() => expect(memory.read()?.expanded.size).toBe(1));
    initial.unmount();
    requests.length = 0;
    const again = render(view);
    expect(await screen.findByRole("heading", { name: /Lioness · S03E01/ })).toHaveFocus();
    expect(requests).toHaveLength(2);
    expect(requests.every(url => url.includes("search=Prairie"))).toBe(true);
    expect(window.location.href).not.toContain("Prairie");
    again.unmount();
    revision = "after";
    requests.length = 0;
    render(view);
    await screen.findByRole("heading", { name: "Ready movie" });
    expect(screen.queryByText("Lioness")).not.toBeInTheDocument();
    expect(requests).toHaveLength(1);
  });

  it("drops transient search across a server, account or permission change", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(library)));
    function Host({ account, allowed }: { account: string; allowed: boolean }) {
      const memory = useBrowseMemory(account, allowed);
      return allowed ? <BrowsePage key={memory.scope} listenerId={account} memory={memory} preferences={preferences}
        onNowPlaying={() => undefined} onOpenSettings={() => undefined} /> : null;
    }
    const view = render(<Host account="reader" allowed />);
    const field = () => screen.getByRole("combobox", { name: "Search library" });
    await screen.findByText("Ready movie");
    fireEvent.change(field(), { target: { value: "Secret" } });
    view.rerender(<Host account="reader" allowed={false} />);
    view.rerender(<Host account="reader" allowed />);
    expect(field()).toHaveValue("");
    fireEvent.change(field(), { target: { value: "Secret" } });
    view.rerender(<Host account="other" allowed />);
    expect(field()).toHaveValue("");
    fireEvent.change(field(), { target: { value: "Secret" } });
    window.history.replaceState(null, "", "/?server=second#browse");
    view.rerender(<Host account="other" allowed />);
    expect(field()).toHaveValue("");
    await screen.findByText("Ready movie");
  });

  it("submits a fast search once without competing announcements, including zero matches", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("search=")
      ? { ...library, total: 0, items: [], mediaTypeCounts: { movies: 0, episodes: 0 } } : library)));
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    await screen.findByText("Ready movie");
    const field = screen.getByRole("combobox", { name: "Search library" });
    field.focus();
    fireEvent.change(field, { target: { value: "Prairie" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await screen.findByText("No matching titles");
    const heading = screen.getByRole("heading", { name: "Library results" });
    expect(heading).toHaveFocus();
    expect(heading).toHaveAccessibleDescription("0 titles");
    expect(screen.queryByText(/0 movies and 0 TV/)).not.toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([true, false])("describes a stale availability check and offers refresh only to admins (admin=%s)", async admin => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...library, availabilityStale: true, lastVerifiedAt: library.lastScanAt })));
    render(<BrowsePage listenerId={admin ? undefined : "reader"} preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    expect(await screen.findByText(/Last verified/)).toBeVisible();
    expect(Boolean(screen.queryByRole("button", { name: "Refresh now" }))).toBe(admin);
  });

  it("uses account-specific listener filters without changing saved playback or exposing refresh", async () => {
    window.history.replaceState(null, "", "/?primary=fr&companion=missing&q=another-account#browse");
    const fetcher = vi.fn(async (_input: string | URL | Request) => Response.json(library));
    vi.stubGlobal("fetch", fetcher);
    const view = (id: string) => <BrowsePage key={id} listenerId={id} preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />;
    const { rerender } = render(view("listener-one"));
    await screen.findByText("Ready movie");
    expect(screen.queryByRole("button", { name: "Refresh library" })).not.toBeInTheDocument();
    openFilters();
    expect(screen.getByRole("combobox", { name: "Primary language" })).toHaveValue("en");
    expect(screen.getByRole("combobox", { name: "Search library" })).toHaveValue("");
    expect(String(fetcher.mock.calls[0]?.[0])).toContain("primaryLanguage=en");
    fireEvent.change(screen.getByRole("combobox", { name: "Primary language" }), { target: { value: "es" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Companion track type" }), { target: { value: "description" } });
    await waitFor(() => expect(fetcher.mock.calls.some(([url]) => String(url).includes("primaryLanguage=es&trackType=description"))).toBe(true));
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
  it("shows titles with the preferred primary language, including missing companion audio", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(library), { status: 200, headers: { "Content-Type": "application/json" } })));
    const { container } = render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);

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
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ...library, items: [
      { ...episode, seriesId: null },
      { ...episode, id: "emby:episode-second", seriesId: null, episodeNumber: 2, title: "New Destination" },
    ] })));
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    expect(await screen.findByRole("heading", { name: "Lioness · S03E01 · New Orders" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Lioness · S03E02 · New Destination" })).toBeVisible();
    openFilters();
    fireEvent.click(screen.getByRole("button", { name: "Show results" }));
    expect(screen.getByRole("button", { name: /^Filters/ })).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(screen.getByRole("heading", { name: "Library results" })).toHaveFocus());
    expect(screen.getByRole("heading", { name: "Library results" })).toHaveAccessibleDescription("3 titles");
  });

  it("jumps to a suggested episode, opening its group without changing filters or starting playback", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      const filtered = new URL(input, location.origin).searchParams.get("search") === "New";
      return Response.json(filtered ? { ...library, total: 1, mediaTypeCounts: { movies: 0, episodes: 1 }, items: [library.items[2]] } : library);
    }));
    const onNowPlaying = vi.fn();
    render(<BrowsePage preferences={preferences} onNowPlaying={onNowPlaying} onOpenSettings={() => undefined} />);
    await screen.findByRole("heading", { name: "Ready movie" });
    const field = screen.getByRole("combobox", { name: "Search library" });
    field.focus();
    fireEvent.input(field, { target: { value: "New" } });
    const option = await screen.findByRole("option", { name: /New Orders.*Lioness.*S03E01/ });
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: "Skip to results" })).toBeVisible();
    expect(screen.getByText("1 title: 0 movies and 1 TV episode.")).toHaveAttribute("role", "status");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field).toHaveAttribute("aria-activedescendant", option.id);
    fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("heading", { name: "Lioness · S03E01 · New Orders" })).toHaveFocus();
    expect(screen.getByRole("article", { name: "Lioness · S03E01 · New Orders" })).toBeVisible();
    expect(screen.queryByRole("listbox", { name: "Library suggestions" })).not.toBeInTheDocument();
    expect(field).toHaveValue("New");
    expect(onNowPlaying).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.every(([url]) => String(url).startsWith("/api/library?"))).toBe(true);
  });

  it("applies Browse filters without changing the account language preference", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      requests.push(`${init?.method ?? "GET"} ${url} ${String(init?.body ?? "")}`);
      const filtered = url.includes("companion=missing") ? { ...library, total: 1, mediaTypeCounts: { movies: 1, episodes: 0 }, items: [library.items[1]] } : library;
      return new Response(JSON.stringify(filtered), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    const view = <BrowsePage preferences={{ primaryLanguage: "eng", companionLanguage: "es", companionTrackType: "description", nextEpisodeBehavior: "always" }}
      onNowPlaying={() => undefined} onOpenSettings={() => undefined} />;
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
    await waitFor(() => expect(requests.some((value) => value.includes("primaryLanguage=es"))).toBe(true));
    expect(requests.every((value) => value.startsWith("GET /api/library?"))).toBe(true);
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
    expect(requests.every((value) => value.startsWith("GET /api/library?"))).toBe(true);
  });

  it("reloads filtered results when a manual library refresh finishes", async () => {
    const televisionOnly = { ...library, total: 1, mediaTypeCounts: { movies: 0, episodes: 1 }, items: [library.items[2]] };
    let refreshRequested = false;
    let refreshedBrowseCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/library/refresh" && init?.method === "POST") {
        refreshRequested = true;
        return new Response(JSON.stringify({ status: "scanning" }), { status: 202, headers: { "Content-Type": "application/json" } });
      }
      if (url === "/api/library/scan-status") {
        return Response.json({ scanning: false, lastScanAt: library.lastScanAt, lastFailureAt: null });
      }
      if (refreshRequested) refreshedBrowseCount += 1;
      const result = refreshRequested ? library : televisionOnly;
      return new Response(JSON.stringify(result), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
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
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      if (input === "/api/library/refresh") return Response.json({ status: "scanning" }, { status: 202 });
      if (input === "/api/library/scan-status") return Response.json({
        scanning: false, lastScanAt: library.lastScanAt, lastFailureAt: "2026-11-24T00:00:00.000Z",
      });
      return Response.json(library);
    }));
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
        return Response.json({ ...library, total: 1, mediaTypeCounts: { movies: 1, episodes: 0 }, items: [library.items[0]] });
      }
      expect(query.get("primaryLanguage")).toBe("es");
      expect(query.get("companion")).toBe("en");
      expect(query.get("trackType")).toBe("description");
      return Response.json({ ...library, total: 0, mediaTypeCounts: { movies: 0, episodes: 0 }, items: [] });
    });
    vi.stubGlobal("fetch", fetcher);
    const view = <BrowsePage preferences={{ primaryLanguage: "es", companionLanguage: "en", companionTrackType: "description", nextEpisodeBehavior: "always" }}
      onNowPlaying={() => undefined} onOpenSettings={() => undefined} />;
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

  it("queries once for a rapid typing burst and does not repeat an unfiltered initial load", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(library)));
    render(<BrowsePage listenerId="synthetic-listener" preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    await screen.findByText("Ready movie");
    const fetcher = vi.mocked(fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const search = screen.getByRole("combobox", { name: "Search library" });
    for (const value of ["r", "re", "rea", "ready"]) fireEvent.change(search, { target: { value } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(String(fetcher.mock.calls[1]?.[0])).toContain("search=ready");
  });

  it.each(["search", "filter"])("does not label earlier results as a failed %s; retries the current read", async (type) => {
    let failed = true;
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string) => {
      requests.push(input);
      const params = new URL(input, location.origin).searchParams;
      const second = params.get("search") === "Missing" || params.get("companion") === "missing";
      if (second && failed) return Response.json({ error: "Catalog busy." }, { status: 503 });
      return Response.json({ ...library, total: 1, items: [library.items[second ? 1 : 0]] });
    }));
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    expect(await screen.findByText("Ready movie")).toBeVisible();
    const search = screen.getByRole("combobox", { name: "Search library" });
    let editing = search;
    if (type === "search") {
      search.focus();
      fireEvent.change(search, { target: { value: "Missing" } });
    }
    else {
      openFilters();
      editing = screen.getByRole("combobox", { name: "Companion language" });
      editing.focus();
      fireEvent.change(editing, { target: { value: "missing" } });
    }
    expect(await screen.findByRole("alert")).toHaveTextContent("Catalog busy.");
    expect(editing).toHaveFocus();
    expect(screen.queryByText("Ready movie")).not.toBeInTheDocument();
    expect(screen.getByText("Results unavailable")).toBeVisible();
    failed = false;
    const retry = screen.getByRole("button", { name: "Retry search" });
    if (type === "filter") expect(retry.compareDocumentPosition(editing)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(retry);
    expect(search).toHaveFocus();
    expect(await screen.findByRole("heading", { name: "Missing movie" })).toBeVisible();
    expect(requests).toHaveLength(3);
    expect(requests[1]).toEqual(requests[2]);
  });

  it("keeps same-query results after a pagination failure", async () => {
    const fetcher = vi.fn(async (input: string) => {
      if (input.includes("offset=1")) return Response.json({ error: "Another page is unavailable." }, { status: 503 });
      return Response.json({ ...library, items: [library.items[0]], hasMore: true });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more (1 of 3)" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Another page is unavailable.");
    expect(screen.getByText("Ready movie")).toBeVisible();
    expect(screen.getByRole("button", { name: "Load more (1 of 3)" })).toBeEnabled();
  });

  it.each([false, true])("refetches a listener's first authorized page after Load more fails (revoked=%s)", async revoked => {
    let recovering = false;
    const fetcher = vi.fn(async (input: string) => {
      if (input.includes("offset=1")) return Response.json({ error: "Another page is unavailable." }, { status: 503 });
      return Response.json({ ...library, total: recovering && revoked ? 0 : 3,
        scopeRevision: (recovering && revoked ? "after-revocation" : "before-revocation"),
        items: recovering && revoked ? [] : [library.items[0]], hasMore: !(recovering && revoked) });
    });
    vi.stubGlobal("fetch", fetcher);
    render(<BrowsePage listenerId="fixture-listener" preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more (1 of 3)" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t load library results.");
    expect(screen.getByText("Results unavailable")).toBeVisible();
    expect(screen.queryByText("Ready movie")).not.toBeInTheDocument();
    expect(screen.queryByText("0 titles")).not.toBeInTheDocument();
    recovering = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry search" }));
    expect(screen.getByRole("heading", { name: "Library results" })).toHaveFocus();
    if (revoked) {
      expect(await screen.findByText("No matching titles")).toBeVisible();
      expect(screen.queryByText("Ready movie")).not.toBeInTheDocument();
    } else expect(await screen.findByText("Ready movie")).toBeVisible();
    expect(fetcher.mock.calls.at(-1)?.[0]).not.toContain("offset=1");
  });

  it.each(["standard", "description"] as const)("shares effective %s language filters but not search or unrelated URL parameters", async kind => {
    window.history.replaceState(null, "", "/?campaign=fixture&server=fixture-server&q=PersonalSearch#browse");
    const fetcher = vi.fn(async (_input: string) => Response.json(library));
    vi.stubGlobal("fetch", fetcher);
    const current = render(<BrowsePage preferences={{ ...preferences, primaryLanguage: "en", companionLanguage: "es", companionTrackType: kind }}
      onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    await screen.findByRole("heading", { name: "Ready movie" });
    fireEvent.click(screen.getByText("Library actions"));
    fireEvent.click(screen.getByRole("button", { name: "Copy Browse link" }));
    const url = new URL(screen.getByRole<HTMLInputElement>("textbox", { name: "Browse link" }).value);
    expect(Object.fromEntries(url.searchParams)).toEqual({ server: "fixture-server", primary: "en", companion: "es", trackType: kind, media: "all" });
    current.unmount();
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    render(<BrowsePage preferences={{ ...preferences, primaryLanguage: "fr", companionLanguage: "de" }}
      onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    await screen.findByRole("heading", { name: "Ready movie" });
    const received = new URL(fetcher.mock.calls.at(-1)![0], window.location.origin).searchParams;
    expect([received.get("primaryLanguage"), received.get("companion"), received.get("trackType")]).toEqual(["en", "es", kind]);
    expect(received.get("search")).toBeNull();
  });

  it.each([false, true])("announces the final page without stealing focus when the reader moves (moved=%s)", async moved => {
    let resolve!: (response: Response) => void;
    const next = new Promise<Response>(done => { resolve = done; });
    vi.stubGlobal("fetch", vi.fn(async (input: string) => input.includes("offset=1") ? next :
      Response.json({ ...library, total: 2, items: [library.items[0]], hasMore: true })));
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    const more = await screen.findByRole("button", { name: "Load more (1 of 2)" });
    more.focus();
    fireEvent.click(more);
    if (moved) screen.getByRole("combobox", { name: "Search library" }).focus();
    resolve(Response.json({ ...library, total: 2, items: [library.items[1]], hasMore: false }));
    expect(await screen.findByText("Loaded 1 more title. All results are shown.")).toHaveAttribute("role", "status");
    expect(moved ? screen.getByRole("combobox", { name: "Search library" }) : screen.getByRole("heading", { name: "Missing movie" })).toHaveFocus();
  });

  it("restores filters from the URL and offers an explicit results focus target", async () => {
    window.history.replaceState(null, "", "/?primary=en&trackType=description&media=movie&q=Ready#browse");
    const requests: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request) => {
      requests.push(String(input));
      return new Response(JSON.stringify({ ...library, total: 1, mediaTypeCounts: { movies: 1, episodes: 0 }, items: [library.items[0]] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }));
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);

    await screen.findByRole("heading", { name: "Ready movie" });
    expect(screen.getByText("Active filters: TV: English · Audio description · Movies")).toBeVisible();
    openFilters();
    expect(screen.getByRole("combobox", { name: "Primary language" })).toHaveValue("en");
    expect(screen.getByRole("combobox", { name: "Companion track type" })).toHaveValue("description");
    expect(screen.getByRole("radio", { name: "Movies" })).toBeChecked();
    expect(screen.getByRole("combobox", { name: "Search library" })).toHaveValue("Ready");
    expect(requests.some((url) => url.includes("primaryLanguage=en") && url.includes("trackType=description") && url.includes("mediaType=movie") && url.includes("search=Ready"))).toBe(true);

    fireEvent.change(screen.getByRole("combobox", { name: "Companion language" }), { target: { value: "en" } });
    await waitFor(() => expect(requests.some(url => url.includes("companion=en&trackType=description"))).toBe(true));
    const skip = await screen.findByRole("button", { name: "Skip to results" });
    fireEvent.click(skip);
    expect(screen.getByRole("heading", { name: "Library results" })).toHaveFocus();
  });
});
