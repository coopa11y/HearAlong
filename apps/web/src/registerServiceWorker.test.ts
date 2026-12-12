import { expect, it, vi } from "vitest";
import { registerServiceWorker } from "./registerServiceWorker.js";

it("registers and updates offline support on the first visit", async () => {
  const update = vi.fn().mockResolvedValue(undefined);
  const register = vi.fn().mockResolvedValue({ update });
  expect(await registerServiceWorker({ register })).toBe(true);
  expect(register).toHaveBeenCalledWith("/service-worker.js", { updateViaCache: "none" });
  expect(update).toHaveBeenCalledOnce();
});

it("leaves online playback available when registration or update is blocked", async () => {
  expect(await registerServiceWorker({ register: vi.fn().mockRejectedValue(new Error("blocked")) })).toBe(false);
  expect(await registerServiceWorker({ register: vi.fn().mockResolvedValue(undefined) })).toBe(false);
  const update = vi.fn().mockRejectedValue(new Error("offline"));
  expect(await registerServiceWorker({ register: vi.fn().mockResolvedValue({ update }) })).toBe(false);
});
