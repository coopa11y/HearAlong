import { afterEach, expect, it, vi } from "vitest";
import { libraryApi } from "./libraryApi.js";
import { request } from "./settingsRequest.js";
import { matchesResponse } from "./responseContract.js";
import { status } from "../setup/settingsTestSupport.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reads back an uncertain schedule write once and never replays it", async () => {
  const saved = { ...status, account: { role: "admin" } };
  const send = vi.fn().mockRejectedValueOnce(new TypeError()).mockResolvedValueOnce(Response.json(saved));
  vi.stubGlobal("fetch", send);
  expect(await libraryApi.saveSchedule(360, 60)).toEqual(saved);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0]?.[1].headers.get("If-Match")).toBe('"library-60"');
  expect(send.mock.calls[1]?.[0]).toBe("/api/setup/status");
  expect(send.mock.calls[1]?.[1].method).toBeUndefined();
});

it("never mistakes an unrelated or locked status for confirmation", async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce(Response.json({ ...status, account: null }));
  vi.stubGlobal("fetch", send);
  await expect(libraryApi.saveSchedule(360, 60)).rejects.toMatchObject({ code: "outcome_unknown" });
  expect(send).toHaveBeenCalledTimes(2);
});

it("preserves cancellation and conflict details without sending a second write", async () => {
  const error = { error: "Reload Settings.", code: "settings_changed" };
  const send = vi.fn().mockResolvedValueOnce(Response.json(error, { status: 409 }));
  vi.stubGlobal("fetch", send);
  await expect(libraryApi.saveSchedule(60, 360)).rejects.toMatchObject({ status: 409, code: error.code });
  expect(send).toHaveBeenCalledOnce();
  const signal = AbortSignal.abort();
  send.mockRejectedValueOnce(signal.reason);
  await expect(request("/api/setup/status", { signal })).rejects.toBe(signal.reason);
});

it("checks only the fields each read needs and bounds the wait", async () => {
  const send = vi.fn().mockResolvedValue(Response.json({ items: [null] }));
  vi.stubGlobal("fetch", send);
  await expect(request("/api/library")).rejects.toMatchObject({ code: "invalid_response" });
  expect(send.mock.calls[0]?.[1].signal).toBeDefined();
  expect(matchesResponse("/api/session", { state: "ready", nowPlaying: {} })).toBe(false);
  expect(
    matchesResponse("/api/library?limit=1", { primaryLanguages: [], companionLanguages: [], scanning: false }),
  ).toBe(true);
});
