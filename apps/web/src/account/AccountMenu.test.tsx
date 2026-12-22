import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountMenu } from "./AccountMenu.js";

const account = { id: "owner", username: "Fixture", role: "admin", owner: true } as const;
const trigger = () => screen.getByRole("button", { name: "Account and settings" });
const item = (name: string) => screen.getByRole(name === "My account" ? "link" : "button", { name });

describe("Account and settings disclosure", () => {
  afterEach(cleanup);

  it("dismisses with Escape, restores focus, and does not strand keyboard focus outside the disclosure", () => {
    render(
      <>
        <AccountMenu
          account={account}
          current="playback"
          onNavigate={vi.fn()}
          onOpenSettings={vi.fn()}
          onSignOut={vi.fn()}
        />
        <button>Outside</button>
      </>,
    );
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    item("My account").focus();
    fireEvent.keyDown(item("My account"), { key: "Escape" });
    expect(trigger()).toHaveFocus();
    expect(screen.queryByRole("link", { name: "My account" })).not.toBeInTheDocument();
    fireEvent.click(trigger());
    fireEvent.pointerDown(item("Outside"));
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps admin actions out of the listener disclosure and reports a sign-out failure", async () => {
    const signOut = vi.fn().mockRejectedValue(new Error("Fixture is offline."));
    const navigate = vi.fn();
    render(
      <AccountMenu
        account={{ ...account, role: "listener", owner: false }}
        current="playback"
        onNavigate={navigate}
        onOpenSettings={vi.fn()}
        onSignOut={signOut}
      />,
    );
    fireEvent.click(trigger());
    expect(screen.queryByRole("link", { name: "Admin settings" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Wiki (opens in a new tab)" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Troubleshooting" })).not.toBeInTheDocument();
    expect(navigate).not.toHaveBeenCalled();
    fireEvent.click(item("Sign out"));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Fixture is offline."));
    expect(signOut).toHaveBeenCalledTimes(1);
  });

  it("opens the bundled wiki directly in a new tab without navigating the app", () => {
    const navigate = vi.fn();
    render(
      <AccountMenu
        account={account}
        current="playback"
        onNavigate={navigate}
        onOpenSettings={vi.fn()}
        onSignOut={vi.fn()}
      />,
    );
    fireEvent.click(trigger());
    const wiki = screen.getByRole("link", { name: "Wiki (opens in a new tab)" });
    expect(wiki).toHaveAttribute("href", "/docs/index.html");
    expect(wiki).toHaveAttribute("target", "_blank");
    wiki.focus();
    fireEvent.click(wiki);
    expect(navigate).not.toHaveBeenCalled();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(trigger()).toHaveFocus();
  });

  it("announces pending sign-out immediately, suppresses duplicates and keeps the action focused on failure", async () => {
    let reject!: (reason: Error) => void;
    const signOut = vi.fn(
      () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    );
    render(
      <AccountMenu
        account={account}
        current="playback"
        onNavigate={vi.fn()}
        onOpenSettings={vi.fn()}
        onSignOut={signOut}
      />,
    );
    fireEvent.click(trigger());
    const action = item("Sign out");
    action.focus();
    fireEvent.click(action);
    fireEvent.click(action);
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(action).toHaveAttribute("aria-busy", "true");
    expect(action.querySelector("[data-visible=true]")?.textContent).toBe("Signing out…");
    expect(screen.getByRole("status")).toHaveTextContent("Signing out…");
    reject(new Error("Try again."));
    expect(await screen.findByRole("alert")).toHaveTextContent("Try again.");
    expect(action).toHaveFocus();
    expect(action).not.toHaveAttribute("aria-disabled");
  });
});
