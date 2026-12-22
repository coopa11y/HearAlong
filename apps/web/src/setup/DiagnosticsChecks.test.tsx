import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { SetupStatus } from "@hearalong/shared";
import { status, json, unmanaged, renderSettings } from "./settingsTestSupport.js";
import { registerSettingsFixture } from "./adminSettingsFixture.js";

describe("Diagnostics Checks", () => {
  registerSettingsFixture();

  it("reports blocked storage even with a current preparation heartbeat", async () => {
    const gib = 1024 ** 3;
    vi.mocked(fetch).mockResolvedValue(
      json({
        available: true,
        message: "Increase the prepared audio budget.",
        storage: {
          usedBytes: 32 * gib,
          limitBytes: 32 * gib,
          freeBytes: 10 * gib,
          reserveBytes: gib,
          blocked: "byte-limit",
        },
      }),
    );
    renderSettings("diagnostics");
    const button = screen.getByRole("button", { name: "Run check: Companion Preparation" });
    button.focus();
    fireEvent.click(button);
    expect(await screen.findByText(/32 GiB of 32 GiB used/)).toBeVisible();
    expect(screen.getByRole("status")).toHaveTextContent("Needs attention. Increase the prepared audio budget.");
    expect(button).toHaveFocus();
  });

  it("runs read-only diagnostics on demand and shows next steps without copying private connection data", async () => {
    const fetcher = vi.mocked(fetch);
    fetcher.mockImplementation(async input => {
      const url = String(input);
      if (url === "/api/health") return json({ status: "error", reason: "decoder-unavailable" }, 503);
      if (url === "/api/media-server/health?server=default")
        return json({ status: "error", error: "do not show this private provider error" }, 503);
      if (url === "/api/setup/plugins") return json(unmanaged);
      if (url === "/api/setup/companion-audio/status")
        return json({ available: true, message: "Preparation is ready." });
      throw new Error(`Unexpected request: ${url}`);
    });
    renderSettings("diagnostics", vi.fn(), status, false);
    const tab = screen.getByRole("tab", { name: "Diagnostics" });
    expect(tab).toHaveFocus();
    expect(fetcher).not.toHaveBeenCalled();
    const table = screen.getByRole("table", { name: "Installation checks" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map(header => header.textContent),
    ).toEqual(["Check", "Status", "Last run", "Actions"]);
    const run = screen.getByRole("button", { name: "Run all checks" });
    expect(screen.getAllByText("Not run")).toHaveLength(4);
    run.focus();
    fireEvent.click(run);
    await screen.findByText("Checks complete. 2 passed, 2 need attention, 0 skipped.");
    const firstResult = within(table).getByRole("rowheader", { name: "HearAlong and audio decoder" });
    const copy = screen.getByRole("button", { name: "Copy support summary" });
    expect(copy.compareDocumentPosition(firstResult)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(screen.getByText(/both containers mount the shared decoder socket/)).toBeVisible();
    const decoder = within(firstResult.closest("tr")!);
    expect(decoder.getByText("Needs attention")).toBeVisible();
    expect(decoder.getByText(/both containers mount the shared decoder socket/)).toBeVisible();
    expect(decoder.getByRole("time")).toHaveAttribute("datetime", expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/));
    const media = within(table).getByRole("rowheader", { name: "Test Emby (Emby)" }).closest("tr")!;
    expect(within(media).getByText("Needs attention")).toBeVisible();
    expect(
      within(within(table).getByRole("rowheader", { name: "Companion Preparation" }).closest("tr")!).getByText(
        "Passed",
      ),
    ).toBeVisible();
    expect(run).toHaveFocus();
    expect(fetcher.mock.calls.every(([, init]) => init?.method === undefined)).toBe(true);
    expect(fetcher.mock.calls.filter(([url]) => url === "/api/setup/plugins")).toHaveLength(1);
    const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    try {
      copy.focus();
      fireEvent.click(copy);
      const report = await screen.findByRole("textbox", { name: "Support summary" });
      expect(report.compareDocumentPosition(firstResult)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(copy).toHaveFocus();
      const value = (report as HTMLTextAreaElement).value;
      expect(value).toContain("Emby connection 1: Needs attention.");
      expect(value).not.toMatch(/emby\.test|Test Emby|private provider error/);
    } finally {
      if (original) Object.defineProperty(navigator, "clipboard", original);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
    fireEvent.click(screen.getByRole("button", { name: "Open Media servers" }));
    expect(screen.getByRole("tab", { name: "Media servers" })).toHaveFocus();
  });

  it("checks only the selected server or plugin and preserves prior results on the page", async () => {
    const fetcher = vi.mocked(fetch).mockImplementation(async input => {
      if (input === "/api/media-server/health?server=secondary") return json({ status: "ok" });
      if (input === "/api/setup/plugins")
        return json({ ...unmanaged, plugins: [unmanaged.plugins[0], { ...unmanaged.plugins[1], enabled: false }] });
      throw new Error(`Unexpected diagnostic request: ${String(input)}`);
    });
    let finish = (_response: Response) => {};
    const secondary = new Promise<Response>(resolve => {
      finish = resolve;
    });
    fetcher.mockImplementationOnce(() => secondary);
    renderSettings(
      "diagnostics",
      vi.fn(),
      {
        ...status,
        mediaServers: [
          { id: "default", provider: "emby", name: "Test Emby", ready: true },
          { id: "secondary", provider: "jellyfin", name: "Test Jellyfin", ready: true },
        ],
      },
      false,
    );
    const check = screen.getByRole("button", { name: "Run check: Test Jellyfin (Jellyfin)" });
    check.focus();
    fireEvent.click(check);
    expect(check).toHaveAttribute("aria-busy", "true");
    fireEvent.click(screen.getByRole("button", { name: "Run all checks" }));
    fireEvent.click(screen.getByRole("button", { name: "Run check: Arr Automation" }));
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/media-server/health?server=secondary"]);
    finish(json({ status: "ok" }));
    expect(await screen.findByText(/Test Jellyfin \(Jellyfin\): Passed/)).toHaveAttribute("role", "status");
    expect(check).toHaveFocus();
    expect(screen.getAllByText("Not run")).toHaveLength(4);

    fireEvent.click(screen.getByRole("button", { name: "Run check: Arr Automation" }));
    expect(await screen.findByText(/Arr Automation: Not checked/)).toHaveAttribute("role", "status");
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "/api/media-server/health?server=secondary",
      "/api/setup/plugins",
    ]);
    expect(screen.getByText("Passed")).toBeVisible();
    expect(screen.getAllByText("Not run")).toHaveLength(3);
  });

  it("allows admin checks without exposing the owner-only plugin endpoint", async () => {
    const fetcher = vi.mocked(fetch).mockImplementation(async () => json({ status: "ok" }));
    const admin: SetupStatus = { ...status, account: { id: "admin", username: "Admin", role: "admin", owner: false } };
    renderSettings("diagnostics", vi.fn(), admin, false);
    fireEvent.click(screen.getByRole("button", { name: "Run all checks" }));
    expect(await screen.findByText("Checks complete. 2 passed, 0 need attention, 0 skipped.")).toBeVisible();
    expect(screen.getByText("Only the HearAlong owner can check plugin status.")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /Run check: (Arr Automation|Companion Preparation)/ }),
    ).not.toBeInTheDocument();
    expect(fetcher.mock.calls.map(([url]) => url)).not.toContain("/api/setup/plugins");
  });

  it("stacks diagnostic rows on phones without duplicating controls or losing their descriptions", async () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const fetcher = vi.mocked(fetch).mockImplementation(async () => json({ status: "ok" }));
    renderSettings("diagnostics", vi.fn(), status, false);
    expect(screen.queryByRole("table", { name: "Installation checks" })).not.toBeInTheDocument();
    const list = within(screen.getByRole("list", { name: "Installation checks" }));
    const row = within(list.getByRole("heading", { name: "HearAlong and audio decoder", level: 3 }).closest("li")!);
    expect(row.getByText("Status")).toBeVisible();
    expect(row.getByText("Last run")).toBeVisible();
    expect(row.getByText("Never")).toBeVisible();
    const run = row.getByRole("button", { name: "Run check: HearAlong and audio decoder" });
    expect(run).toHaveAccessibleDescription(/app responds and can reach its decoder/);
    run.focus();
    fireEvent.click(run);
    expect(await row.findByText("Passed")).toBeVisible();
    expect(row.getByRole("time")).toBeVisible();
    expect(run).toHaveFocus();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(["/api/health"]);
  });
});
