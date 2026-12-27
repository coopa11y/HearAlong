import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import { connection, json } from "./settingsTestSupport.js";

export function openSection(title: string) {
  const trigger = screen.getByRole("button", { name: title });
  if (trigger.getAttribute("aria-expanded") === "false") fireEvent.click(trigger);
}

export async function openArrSettings() {
  if (!screen.queryByRole("dialog", { name: "Manage Arr Automation" })) {
    const opener = await screen.findByRole("button", { name: "Manage Arr Automation" });
    if (!screen.queryByRole("dialog", { name: "Manage Arr Automation" })) fireEvent.click(opener);
  }
  await screen.findByRole("button", { name: "Radarr and Sonarr" });
  openSection("Radarr and Sonarr");
}

export async function openPreparationDialog() {
  const opener = await screen.findByRole("button", { name: "Manage Companion Preparation" });
  fireEvent.click(opener);
  return { opener, dialog: screen.getByRole("dialog", { name: "Manage Companion Preparation" }) };
}

export function registerSettingsFixture() {
  beforeEach(() =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async input => {
        if (String(input).endsWith("/media-server/options")) return json(connection);
        if (String(input).endsWith("/endings/search")) return json({ defaultPercentage: null, titles: [] });
        return json({
          available: true,
          configuredPairs: 2,
          ready: 7,
          reviewRequired: 0,
          errors: 0,
          lastCycle: "2026-11-23T12:00:00.000Z",
          message: "Audio preparation is healthy.",
        });
      }),
    ),
  );
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
}
