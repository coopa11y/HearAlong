import { afterEach, expect, it, vi } from "vitest";
import { request } from "./settingsRequest.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("allows a full linked profile check without extending ordinary reads or swallowing cancellation", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  const cancel = new AbortController();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      if (init.signal?.aborted) throw init.signal.reason;
      return Response.json({ primaryLanguages: [], companionLanguages: [], scanning: false });
    }),
  );
  await request("/api/library?limit=1");
  expect(timeout).toHaveBeenLastCalledWith(90_000);
  await request("/api/account/history");
  expect(timeout).toHaveBeenLastCalledWith(15_000);
  cancel.abort();
  await expect(request("/api/library?limit=100", { signal: cancel.signal })).rejects.toBe(cancel.signal.reason);
  expect(timeout).toHaveBeenLastCalledWith(90_000);
});
