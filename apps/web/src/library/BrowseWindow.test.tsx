import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BrowsePage } from "./BrowsePage.js";
import { createBrowseMemory, useBrowseMemory } from "./useBrowseMemory.js";
import { library, preferences, registerBrowseFixture } from "./browseFixture.js";

describe("Browse Window", () => {
  registerBrowseFixture();

  it("does not splice disjoint pages from equal-sized catalog generations", async () => {
    let changed = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const start = url.includes("offset=2") ? 2 : 0;
        const names = changed ? ["B", "C", "D", "E"] : ["A", "B", "C", "D"];
        const items = names.slice(start, start + 2).map(title => ({ ...library.items[0], id: title, title }));
        return Response.json({
          ...library,
          scopeRevision: "same",
          catalogRevision: changed ? "new" : "old",
          total: 4,
          hasMore: start === 0,
          items,
        });
      }),
    );
    render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
    const load = () => screen.findByRole("button", { name: "Load more (2 of 4)" });
    await load();
    changed = true;
    (await load()).focus();
    fireEvent.click(await load());
    const update = await screen.findByRole("button", { name: "Show updates" });
    expect(update).toHaveFocus();
    expect(screen.queryByRole("heading", { name: "D" })).toBeNull();
    fireEvent.click(update);
    expect(await screen.findByRole("heading", { name: "C" })).toBeVisible();
    fireEvent.click(await load());
    expect(await screen.findByRole("heading", { name: "E" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "A" })).toBeNull();
  });

  it("preserves three pages and the reading anchor during scans, then discards them on a changed grant", async () => {
    vi.useFakeTimers();
    let revision = "first";
    let inserted = false;
    const fetcher = vi.fn(async (input: string) => {
      const offset = Number(new URL(input, location.origin).searchParams.get("offset"));
      const total = inserted ? 9 : 8;
      const items = Array.from({ length: 2 }, (_, index) => ({
        ...library.items[0]!,
        id: revision + (offset + index),
        title: revision + " movie " + (offset + index),
      }));
      return Response.json({
        ...library,
        items,
        total,
        scanning: true,
        hasMore: offset + 2 < total,
        scopeRevision: revision,
      });
    });
    vi.stubGlobal("fetch", fetcher);
    await act(async () => {
      render(
        <BrowsePage
          listenerId="reader"
          preferences={preferences}
          onNowPlaying={() => undefined}
          onOpenSettings={() => undefined}
        />,
      );
    });
    for (const count of [2, 4])
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: `Load more (${count} of 8)` }));
      });
    const middle = screen.getByRole("heading", { name: "first movie 3" });
    middle.focus();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(middle).toHaveFocus();
    expect(screen.getAllByRole("article")).toHaveLength(6);
    inserted = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.getByRole("button", { name: "Show updates" })).toBeVisible();
    expect(middle).toHaveFocus();
    revision = "restricted";
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(screen.queryByText(/first movie/)).not.toBeInTheDocument();
    expect(screen.getByText("restricted movie 0")).toBeVisible();
    expect(screen.getAllByRole("article")).toHaveLength(2);
  });

  it.each([true, false])(
    "returns focus after refreshing stale availability only if it would be lost (moved=%s)",
    async moved => {
      let refreshed = false;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string) => {
          if (input === "/api/library/refresh") return Response.json({ status: "scanning" }, { status: 202 });
          if (input === "/api/library/scan-status") {
            refreshed = true;
            return Response.json({ scanning: false, lastScanAt: library.lastScanAt });
          }
          return Response.json({ ...library, availabilityStale: !refreshed });
        }),
      );
      render(<BrowsePage preferences={preferences} onNowPlaying={() => undefined} onOpenSettings={() => undefined} />);
      const button = await screen.findByRole("button", { name: "Refresh now" });
      button.focus();
      fireEvent.click(button);
      const search = screen.getByRole("combobox", { name: "Search library" });
      if (moved) search.focus();
      await waitFor(() => expect(button).not.toBeInTheDocument(), { timeout: 2_500 });
      expect(moved ? search : screen.getByText("Library actions")).toHaveFocus();
    },
  );

  it("does not merge an overlapping page while restoring an authorized reading window", async () => {
    const memory = createBrowseMemory("reader");
    let overlap = false;
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const more = input.includes("offset=1");
        requests.push(input);
        return Response.json({
          ...library,
          scopeRevision: "same",
          total: 2,
          hasMore: !more,
          items: [library.items[more && !overlap ? 1 : 0]],
        });
      }),
    );
    const view = (
      <BrowsePage
        memory={memory}
        listenerId="reader"
        preferences={preferences}
        onNowPlaying={() => undefined}
        onOpenSettings={() => undefined}
      />
    );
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        requests.push(input);
        const more = input.includes("offset=1");
        return Response.json({
          ...library,
          total: 2,
          scopeRevision: revision,
          items: [library.items[more ? 2 : 0]],
          hasMore: !more,
        });
      }),
    );
    const view = (
      <BrowsePage
        listenerId="reader"
        memory={memory}
        preferences={preferences}
        onNowPlaying={() => undefined}
        onOpenSettings={() => undefined}
      />
    );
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json(library)),
    );
    function Host({ account, allowed }: { account: string; allowed: boolean }) {
      const memory = useBrowseMemory(account, allowed);
      return allowed ? (
        <BrowsePage
          key={memory.scope}
          listenerId={account}
          memory={memory}
          preferences={preferences}
          onNowPlaying={() => undefined}
          onOpenSettings={() => undefined}
        />
      ) : null;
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

  it.each([false, true])(
    "refetches a listener's first authorized page after Load more fails (revoked=%s)",
    async revoked => {
      let recovering = false;
      const fetcher = vi.fn(async (input: string) => {
        if (input.includes("offset=1"))
          return Response.json({ error: "Another page is unavailable." }, { status: 503 });
        return Response.json({
          ...library,
          total: recovering && revoked ? 0 : 3,
          scopeRevision: recovering && revoked ? "after-revocation" : "before-revocation",
          items: recovering && revoked ? [] : [library.items[0]],
          hasMore: !(recovering && revoked),
        });
      });
      vi.stubGlobal("fetch", fetcher);
      render(
        <BrowsePage
          listenerId="fixture-listener"
          preferences={preferences}
          onNowPlaying={() => undefined}
          onOpenSettings={() => undefined}
        />,
      );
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
    },
  );
});
