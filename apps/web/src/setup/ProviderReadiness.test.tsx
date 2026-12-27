import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { providerCapabilities, type SetupStatus } from "@hearalong/shared";
import { workspaceAccess } from "../components/workspaceAccess.js";
import { renderSettings, status } from "./settingsTestSupport.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("uses the server's next action over stale step data and falls back for an earlier server", () => {
  const initial: SetupStatus = {
    ...status,
    mode: "setup",
    readiness: { serverId: "default", provider: "plex", capabilities: providerCapabilities.plex, nextAction: "access" },
  };
  expect(workspaceAccess(initial, "default").initialTab).toBe("access");
  const view = renderSettings("emby", vi.fn(), initial);
  expect(screen.getByText(/confirm library access and choose playback devices/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save configuration" })).not.toBeInTheDocument();
  view.unmount();
  const previous = { ...status, mode: "setup" } as const;
  renderSettings("emby", vi.fn(), previous);
  expect(screen.getByRole("button", { name: "Save configuration" })).toBeEnabled();
});

it("switches credential labels, instructions and example ports together", async () => {
  renderSettings("emby");
  fireEvent.click(screen.getByRole("button", { name: "Add media server" }));
  const provider = await screen.findByRole("combobox", { name: "Media server type" });
  fireEvent.change(provider, { target: { value: "plex" } });
  expect(screen.getByLabelText("Plex server token")).toBeVisible();
  expect(screen.getByText("http://plex:32400")).toBeVisible();
  expect(screen.queryByText(/dedicated API key/)).not.toBeInTheDocument();
  fireEvent.change(provider, { target: { value: "jellyfin" } });
  expect(screen.getByLabelText("API key")).toBeVisible();
  expect(screen.getByText("http://jellyfin:8096")).toBeVisible();
  expect(screen.queryByLabelText("Plex server token")).not.toBeInTheDocument();
});
