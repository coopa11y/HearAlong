import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BrowsePage } from "./BrowsePage.js";
import { library, preferences, openFilters, registerBrowseFixture } from "./browseFixture.js";

describe("Browse Search", () => {
  registerBrowseFixture();

  it("submits a fast search once without competing announcements, including zero matches", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        Response.json(
          url.includes("search=")
            ? { ...library, total: 0, items: [], mediaTypeCounts: { movies: 0, episodes: 0 } }
            : library,
        ),
      ),
    );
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

  it("jumps to a suggested episode, opening its group without changing filters or starting playback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const filtered = new URL(input, location.origin).searchParams.get("search") === "New";
        return Response.json(
          filtered
            ? { ...library, total: 1, mediaTypeCounts: { movies: 0, episodes: 1 }, items: [library.items[2]] }
            : library,
        );
      }),
    );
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

  it("queries once for a rapid typing burst and does not repeat an unfiltered initial load", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(library)),
    );
    render(
      <BrowsePage
        listenerId="synthetic-listener"
        preferences={preferences}
        onNowPlaying={() => undefined}
        onOpenSettings={() => undefined}
      />,
    );
    await screen.findByText("Ready movie");
    const fetcher = vi.mocked(fetch);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const search = screen.getByRole("combobox", { name: "Search library" });
    for (const value of ["r", "re", "rea", "ready"]) fireEvent.change(search, { target: { value } });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(String(fetcher.mock.calls[1]?.[0])).toContain("search=ready");
  });

  it.each(["search", "filter"])(
    "does not label earlier results as a failed %s; retries the current read",
    async type => {
      let failed = true;
      const requests: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string) => {
          requests.push(input);
          const params = new URL(input, location.origin).searchParams;
          const second = params.get("search") === "Missing" || params.get("companion") === "missing";
          if (second && failed) return Response.json({ error: "Catalog busy." }, { status: 503 });
          return Response.json({ ...library, total: 1, items: [library.items[second ? 1 : 0]] });
        }),
      );
      render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
      expect(await screen.findByText("Ready movie")).toBeVisible();
      const search = screen.getByRole("combobox", { name: "Search library" });
      let editing = search;
      if (type === "search") {
        search.focus();
        fireEvent.change(search, { target: { value: "Missing" } });
      } else {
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
    },
  );
});
