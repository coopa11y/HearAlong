import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import axe from "axe-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SetupStatus } from "@hearalong/shared";
import { OwnerLogin } from "./OwnerLogin.js";

const lockedStatus: SetupStatus = {
  mode: "ready",
  locked: true,
  ownerPasswordConfigured: true,
  currentStep: "review",
  completedSteps: [],
  draft: {
    ownerName: "Owner",
    emby: { url: "", serverName: "", apiKeyConfigured: false },
    access: { userId: "", userName: "", allowAllDevices: false, allowedDevices: [] },
    mediaPaths: [],
    companionAudio: { source: "embedded", pathMappings: [], processingDevice: "cpu", minimumConfidence: 0.9 },
    arrIntegration: {
      enabled: false,
      sourcePolicy: "keep",
      retentionDays: 7,
      automaticRepair: false,
      companionCandidateLimit: 3,
      replaceUnhealthyPrimary: false,
    },
    playback: { nextEpisodeBehavior: "always", primaryLanguage: "eng" },
    library: { refreshIntervalMinutes: 360 },
  },
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("owner sign in", () => {
  it("signs in once with password-manager friendly fields and no accessibility violations", async () => {
    const authenticated = { ...lockedStatus, locked: false };
    const onAuthenticated = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        String(input).endsWith("/api/setup/login")
          ? new Response(null, { status: 204 })
          : new Response(JSON.stringify(authenticated), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            }),
      ),
    );
    const { container } = render(<OwnerLogin status={lockedStatus} standalone onAuthenticated={onAuthenticated} />);

    const username = screen.getByRole("textbox", { name: "Username" });
    expect(username).toHaveValue("");
    fireEvent.change(username, { target: { value: "Listener" } });
    expect(screen.getByRole("textbox", { name: "Username" })).toHaveAttribute("autocomplete", "username");
    const password = screen.getByLabelText("Password");
    expect(password).toHaveAttribute("autocomplete", "current-password");
    fireEvent.change(password, { target: { value: "saved owner password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(onAuthenticated).toHaveBeenCalledWith(authenticated));
    expect((await axe.run(container, { rules: { "color-contrast": { enabled: false } } })).violations).toEqual([]);
  });

  it("announces a rejected password and returns focus to the password field", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "The owner password is incorrect." }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    render(<OwnerLogin status={lockedStatus} standalone onAuthenticated={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Username" }), { target: { value: "Listener" } });
    const password = screen.getByLabelText("Password");
    fireEvent.change(password, { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByText("The owner password is incorrect.")).toBeInTheDocument();
    await waitFor(() => expect(password).toHaveFocus());
  });
});
