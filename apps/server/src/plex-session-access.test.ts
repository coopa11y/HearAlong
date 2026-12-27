import type { ManagedAccount } from "@hearalong/shared";
import { afterEach, expect, it, vi } from "vitest";
import { config } from "./config.js";
import { activePlaybackSessions } from "./emby.js";
import { embyConnection } from "./emby-connection.js";
import { associatePlexProfile } from "./plex-profile.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("checks every linked Plex title in bounded batches and never grants access from a failed or stale check", async () => {
  vi.spyOn(config, "mediaProvider", "get").mockReturnValue("plex");
  vi.spyOn(config, "embyUrl", "get").mockReturnValue("https://plex.fixture");
  vi.spyOn(config, "embyApiKey", "get").mockReturnValue("fixture-owner");
  vi.spyOn(config, "mediaServerId", "get").mockReturnValue("server");
  vi.spyOn(config, "allowedPlaybackDevices", "get").mockReturnValue(null);
  const listener: ManagedAccount = {
    id: "listener",
    username: "Listener",
    enabled: true,
    owner: false,
    role: "listener",
    embyUserId: "42",
    embyDeviceId: null,
    grantSource: embyConnection().grantSource,
  };
  associatePlexProfile(listener, { userId: "42", clientId: "fixture", name: "Listener", token: "fixture-user" });
  const items = Array.from({ length: 16 }, (_, index) => ({
    type: "movie",
    ratingKey: String(index),
    User: { id: "42" },
    Session: { id: "session-" + index },
    Player: { state: "playing" },
    viewOffset: 100,
  }));
  items.push({ ...items[15]!, Session: { id: "second-device" } });
  items.push({ ...items[0]!, User: { id: "other" }, ratingKey: "unrelated", Session: { id: "other" } });
  const container = (data: object) => Response.json({ MediaContainer: data });
  const requests: string[] = [];
  const denied = new Set(["4", "12"]);
  let active = 0;
  let peak = 0;
  vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
    const path = new URL(input).pathname;
    if (path === "/") return container({ machineIdentifier: "server" });
    if (path === "/library/sections") return new Response(null, { status: 401 });
    if (path === "/status/sessions") return container({ Metadata: items });
    if (path === "/clients") return container({ size: 0 });
    const id = path.split("/").at(-1)!;
    requests.push(new Headers(init.headers).get("X-Plex-Token") + ":" + id);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    if (denied.has(id)) return new Response(null, { status: 403 });
    if (id === "9") throw new Error("Plex temporarily unavailable");
    return container({ Metadata: [items[Number(id)]] });
  });
  const sessions = await activePlaybackSessions(listener);
  expect(sessions.map(row => row.Id)).toEqual(
    items.filter(row => row.User.id === "42" && !["4", "9", "12"].includes(row.ratingKey)).map(row => row.Session.id),
  );
  expect(requests).toEqual(Array.from({ length: 16 }, (_, index) => "fixture-user:" + index));
  expect(peak).toBe(4);
  denied.add("15");
  expect((await activePlaybackSessions(listener)).some(row => row.NowPlayingItem?.Id === "15")).toBe(false);
});
