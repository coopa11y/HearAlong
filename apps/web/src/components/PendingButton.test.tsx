import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PendingButton } from "./PendingButton.js";

afterEach(cleanup);

it("keeps focus and the action name while work is pending, and blocks duplicate activation", () => {
  const click = vi.fn();
  const view = (pending: boolean, blocked = false) => (
    <PendingButton blocked={blocked} pending={pending} pendingLabel="Testing connections…" onClick={click}>
      Test all
    </PendingButton>
  );
  const { rerender } = render(view(false, true));
  const button = screen.getByRole("button", { name: "Test all" });
  button.focus();
  expect(button).toHaveAttribute("aria-disabled", "true");
  expect(button).not.toHaveAttribute("aria-busy");
  expect(button.querySelector(".progress-spinner")).toBeNull();
  fireEvent.click(button);

  rerender(view(false));
  fireEvent.click(button);
  rerender(view(true));
  expect(screen.getByRole("button", { name: "Test all" })).toBe(button);
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(screen.getByText("Testing connections…").closest("[data-visible]")).toHaveAttribute("data-visible", "true");
  fireEvent.click(button);
  expect(click).toHaveBeenCalledOnce();

  rerender(view(false));
  expect(button).toHaveFocus();
  expect(button).not.toHaveAttribute("aria-busy");
  expect(button).not.toHaveAttribute("aria-disabled");
  expect(button.querySelector(".progress-spinner")).toBeNull();
});
