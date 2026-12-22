import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ConnectionTestBatch } from "./ConnectionTestBatch.js";

it("releases the parent and ignores late results when a test batch is removed", async () => {
  let resolveResult!: (rows: []) => void;
  const delayed = new Promise<[]>(resolve => {
    resolveResult = resolve;
  });
  const first = vi.fn((_signal: AbortSignal) => delayed);
  const next = vi.fn(async () => []);
  const running = vi.fn();
  const { unmount } = render(
    <ConnectionTestBatch
      label="Test connections"
      onRunningChange={running}
      jobs={[
        { name: "First", check: first },
        { name: "Next", check: next },
      ]}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Test connections" }));
  expect(running.mock.calls).toEqual([[true]]);
  unmount();
  expect(first.mock.calls[0]?.[0].aborted).toBe(true);
  expect(running.mock.calls).toEqual([[true], [false]]);
  await act(async () => resolveResult([]));
  expect(next).not.toHaveBeenCalled();
  expect(running.mock.calls).toEqual([[true], [false]]);
});
