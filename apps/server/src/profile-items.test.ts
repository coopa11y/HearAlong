import { afterEach, expect, it, vi } from "vitest";
import { embyConnection } from "./emby-connection.js";
import { visibleProfileItemIds } from "./profile-items.js";

afterEach(() => vi.unstubAllGlobals());

function fixture(
  name: string,
  serve: (start: number, limit: number) => Response,
  provider: "emby" | "jellyfin" = "emby",
) {
  const requests: [number, number][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input);
      const start = Number(url.searchParams.get("StartIndex"));
      const limit = Number(url.searchParams.get("Limit"));
      const user = provider === "emby" ? url.pathname.split("/")[3] : url.searchParams.get("userId");
      expect(user).toBe("listener");
      requests.push([start, limit]);
      return serve(start, limit);
    }),
  );
  const connection = embyConnection(provider, `https://${name}.test`, "synthetic-key", "fixture-server");
  return { requests, read: () => visibleProfileItemIds(connection, "listener", new AbortController().signal) };
}

const items = (start: number, size: number) =>
  Array.from({ length: size }, (_, index) => ({ Id: String(start + index) }));

it("falls back at the same offset under the real provider byte limit and keeps reading fresh permissions", async () => {
  let total = 6800;
  const { read, requests } = fixture("large-payload", (start, limit) => {
    const page = items(start, Math.min(limit, total - start)).map(item => ({
      ...item,
      FixtureMetadata: "x".repeat(1000),
    }));
    return Response.json({ Items: page, TotalRecordCount: total });
  });
  expect((await read()).ids.size).toBe(6800);
  expect(requests).toEqual([
    [0, 5000],
    [0, 2500],
    [2500, 2500],
    [5000, 2500],
  ]);
  total--;
  requests.length = 0;
  const next = await read();
  expect(next.ids.size).toBe(6799);
  expect(next.ids).not.toContain("emby:6799");
  expect(requests).toEqual([
    [0, 2500],
    [2500, 2500],
    [5000, 2500],
  ]);
});

it("advances on actual rows for a Jellyfin cap and stops only at an empty page if the total is missing", async () => {
  const { read, requests } = fixture(
    "jellyfin-cap",
    (start, limit) =>
      Response.json({
        items: items(start, Math.min(1000, limit, 2200 - start)),
      }),
    "jellyfin",
  );
  expect((await read()).ids.size).toBe(2200);
  expect(requests.map(([offset]) => offset)).toEqual([0, 1000, 2000, 2200]);
});

it("supports servers that reject large page sizes, but never retries a permission denial", async () => {
  const allowed = fixture("legacy-limit", (start, limit) =>
    limit > 1000
      ? new Response(null, { status: 400 })
      : Response.json({ Items: items(start, Math.min(limit, 1250 - start)), TotalRecordCount: 1250 }),
  );
  expect((await allowed.read()).ids.size).toBe(1250);
  expect(allowed.requests).toEqual([
    [0, 5000],
    [0, 1000],
    [1000, 1000],
  ]);
  const denied = fixture("denied", () => new Response(null, { status: 403 }));
  await expect(denied.read()).rejects.toThrow("403");
  expect(denied.requests).toEqual([[0, 5000]]);
});

it.each(["duplicate", "changed total", "early empty"])("rejects an inconsistent paged list: %s", async mode => {
  const { read } = fixture(mode.replaceAll(" ", "-"), (start, limit) => {
    if (start === 0) return Response.json({ Items: items(start, limit), TotalRecordCount: 5001 });
    return Response.json({
      Items: mode === "early empty" ? [] : items(mode === "duplicate" ? 0 : start, 1),
      TotalRecordCount: mode === "changed total" ? 5002 : 5001,
    });
  });
  await expect(read()).rejects.toThrow();
});
