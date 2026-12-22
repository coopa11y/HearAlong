import { act, renderHook, cleanup } from "@testing-library/react";
import type { ArrConnectionSettings } from "@hearalong/shared";
import { afterEach, expect, it, vi } from "vitest";
import { useArrConnectionTransaction } from "./useArrConnectionTransaction.js";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("ignores a delayed verification poll completed after a newer manual refresh", async () => {
  vi.useFakeTimers();
  const staged: ArrConnectionSettings = {
    editable: true,
    lastResult: null,
    connections: [],
    pendingRevision: "queued",
    pendingStage: "staged",
  };
  let release!: (response: Response) => void;
  const older = new Promise<Response>(resolve => {
    release = resolve;
  });
  const complete = { ...staged, pendingRevision: null, lastResult: { revision: "queued", result: "applied" } };
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(staged))
    .mockReturnValueOnce(older)
    .mockResolvedValueOnce(Response.json(complete));
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(useArrConnectionTransaction);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(result.current.pending?.revision).toBe("queued");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  await act(() => result.current.refresh());
  const previousPoll = fetcher.mock.calls[1]?.[1] as RequestInit | undefined;
  expect(previousPoll?.signal?.aborted).toBe(true);
  expect(result.current.pending).toBeUndefined();
  await act(async () => release(Response.json(staged)));
  expect(result.current.settings?.lastResult?.revision).toBe("queued");
  expect(result.current.pending).toBeUndefined();
  expect(result.current.notice).toMatch(/updated in another session/);
});

it("sends only one cancel while the controller is settling and reads the outcome once", async () => {
  const initial: ArrConnectionSettings = {
    editable: true,
    lastResult: null,
    connections: [],
    pendingRevision: "queued",
    pendingStage: "staged",
  };
  let release!: (response: Response) => void;
  const cancellation = new Promise<Response>(resolve => {
    release = resolve;
  });
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json(initial))
    .mockReturnValueOnce(cancellation)
    .mockResolvedValueOnce(
      Response.json({ ...initial, pendingRevision: null, lastDiscarded: { revision: "queued", result: "cancelled" } }),
    );
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(useArrConnectionTransaction);
  await act(async () => {});
  await act(async () => {
    void result.current.cancel();
    await result.current.cancel();
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  await act(async () => release(new Response(null, { status: 204 })));
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(result.current.pending).toBeUndefined();
  expect(result.current.notice).toBe("Unclaimed edit cancelled.");
});
