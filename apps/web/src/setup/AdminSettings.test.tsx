import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { describe, expect, it, vi } from "vitest";
import { connection, json, renderSettings } from "./settingsTestSupport.js";
import { openPreparationDialog, registerSettingsFixture } from "./adminSettingsFixture.js";

describe("tabbed owner settings", () => {
  registerSettingsFixture();

  it("exposes the administrative sections in an accessible tab layout", async () => {
    const { container } = renderSettings();
    const labels = ["Media servers", "Companion audio", "Users and access", "Plugins", "Library", "Diagnostics"];
    expect(screen.getAllByRole("tab").map(tab => tab.textContent)).toEqual(labels);
    for (const label of labels) {
      const tab = screen.getByRole("tab", { name: label });
      expect(document.getElementById(tab.getAttribute("aria-controls") ?? "")).toBeInTheDocument();
    }
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("supports standard arrow-key tab navigation", async () => {
    renderSettings();
    const media = screen.getByRole("tab", { name: "Media servers" });
    const companion = screen.getByRole("tab", { name: "Companion audio" });
    expect(media).toHaveFocus();
    fireEvent.keyDown(media, { key: "ArrowDown" });
    await waitFor(() => expect(companion).toHaveFocus());
    expect(companion).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(companion, { key: "ArrowUp" });
    await waitFor(() => expect(media).toHaveFocus());
    fireEvent.keyDown(media, { key: "End" });
    const diagnostics = screen.getByRole("tab", { name: "Diagnostics" });
    await waitFor(() => expect(diagnostics).toHaveFocus());
    fireEvent.keyDown(diagnostics, { key: "Home" });
    await waitFor(() => expect(media).toHaveFocus());
  });

  it("does not steal focus from an editor when tab selection finishes painting", async () => {
    renderSettings();
    const media = screen.getByRole("tab", { name: "Media servers" });
    fireEvent.keyDown(media, { key: "End" });
    const run = screen.getByRole("button", { name: "Run check: HearAlong and audio decoder" });
    run.focus();
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    expect(run).toHaveFocus();
  });

  it("leaves the panel itself out of the tab order", () => {
    renderSettings("library");
    const panel = screen.getByRole("tabpanel", { name: "Library" });
    expect(panel).not.toHaveAttribute("tabindex");
    expect(within(panel).getByRole("button", { name: "Library refresh" })).toHaveProperty("tabIndex", 0);
  });

  it("keeps an account control in the tab order while the list loads", async () => {
    let finishLoading: (response: Response) => void = () => undefined;
    vi.mocked(fetch).mockImplementation(async input =>
      String(input).endsWith("/admin/accounts")
        ? new Promise(resolve => {
            finishLoading = resolve;
          })
        : json(connection),
    );
    renderSettings("accounts");
    const add = screen.getByRole("button", { name: "Add account" });
    expect(add).toHaveAttribute("aria-disabled", "true");
    expect(add).toHaveProperty("tabIndex", 0);
    fireEvent.click(add);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    finishLoading(json([]));
    await waitFor(() => expect(add).not.toHaveAttribute("aria-disabled"));
  });

  it("keeps focus on the phone chooser and makes the current section a named region", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    renderSettings("companion-audio");
    const chooser = screen.getByRole("combobox", { name: "Settings section" });
    expect(chooser).toHaveFocus();
    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    fireEvent.change(chooser, { target: { value: "library" } });
    expect(chooser).toHaveFocus();
    expect(screen.getByRole("region", { name: "Library" })).toBeVisible();
  });

  it("keeps disclosure headings navigable and hides collapsed fields without discarding drafts", async () => {
    renderSettings("plugins");
    await openPreparationDialog();
    const heading = await screen.findByRole("heading", { name: "Preparation settings", level: 3 });
    const trigger = within(heading).getByRole("button", { name: "Preparation settings" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(trigger.getAttribute("aria-controls")!)).not.toBeVisible();
    trigger.focus();
    fireEvent.click(trigger);
    expect(trigger).toHaveFocus();
    const confidence = screen.getByRole("spinbutton", { name: "Minimum confidence" });
    expect(confidence).toHaveAccessibleDescription(/Minimum alignment score.*Higher is stricter; the default is 0\.90/);
    fireEvent.change(confidence, { target: { value: "0.85" } });
    fireEvent.click(trigger);
    expect(confidence).not.toBeVisible();
    expect(trigger).toHaveAccessibleDescription(/Unsaved changes/);
    fireEvent.click(trigger);
    expect(confidence).toHaveValue(0.85);
  });

  it("surfaces a delayed save failure on a collapsed section and keeps the edit", async () => {
    renderSettings("plugins");
    await openPreparationDialog();
    const section = screen.getByRole("button", { name: "Preparation settings" });
    fireEvent.click(section);
    const confidence = screen.getByRole("spinbutton", { name: "Minimum confidence" });
    fireEvent.change(confidence, { target: { value: "0.84" } });
    let finish = (_response: Response) => {};
    vi.mocked(fetch).mockImplementationOnce(
      () =>
        new Promise<Response>(resolve => {
          finish = resolve;
        }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save preparation settings" }));
    fireEvent.click(section);
    expect(section).toHaveAccessibleDescription(/Saving…/);
    await act(async () =>
      finish(new Response(JSON.stringify({ error: "Review preparation settings." }), { status: 400 })),
    );
    const failure = document.getElementById(section.getAttribute("aria-controls")!)!.querySelector('[role="alert"]')!;
    expect(failure.textContent).toBeTruthy();
    await waitFor(() => expect(section).toHaveTextContent(failure.textContent!));
    fireEvent.click(section);
    expect(confidence).toHaveValue(0.84);
    expect(failure).toBeVisible();
  });

  it("restores the selected settings tab and reports later tab changes", () => {
    const onTabChange = vi.fn();
    renderSettings("library", onTabChange);
    expect(screen.getByRole("tab", { name: "Library" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "Library" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "Media servers" }));
    expect(onTabChange).toHaveBeenLastCalledWith("emby");
  });

  it("opens old review links in Media servers without showing a setup walkthrough", () => {
    renderSettings("review");
    const panel = screen.getByRole("tabpanel", { name: "Media servers" });
    expect(within(panel).queryByRole("button", { name: "Save configuration" })).not.toBeInTheDocument();
    expect(within(panel).queryByRole("button", { name: "Setup status" })).not.toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Manage Test Emby (Emby)" })).toBeVisible();
  });
});
