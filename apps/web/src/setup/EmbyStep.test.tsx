import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { EmbyStep } from "./EmbyStep.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([true, false])(
  "discards a late connection test when the provider, URL and key change (success=%s)",
  async success => {
    let respond!: (response: Response) => void;
    const result = new Promise<Response>(resolve => {
      respond = resolve;
    });
    const fetcher = vi
      .fn()
      .mockReturnValueOnce(result)
      .mockResolvedValueOnce(Response.json({ serverName: "Second server" }));
    vi.stubGlobal("fetch", fetcher);
    render(<EmbyStep initialUrl="" initialServerName="" onComplete={() => undefined} />);
    fireEvent.change(screen.getByLabelText("Emby server URL"), { target: { value: "http://first.test:8096" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "synthetic-key" } });
    const test = screen.getByRole("button", { name: "Test connection" });
    fireEvent.click(test);
    expect(test).toHaveAttribute("aria-busy", "true");
    fireEvent.change(screen.getByLabelText("Media server type"), { target: { value: "jellyfin" } });
    fireEvent.change(screen.getByLabelText("Jellyfin server URL"), { target: { value: "http://second.test:8096" } });
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "other-synthetic-key" } });
    respond(
      success
        ? Response.json({ serverName: "First server" })
        : Response.json({ error: "First server failed." }, { status: 400 }),
    );
    await waitFor(() => expect(test).not.toHaveAttribute("aria-busy"));
    expect(screen.queryByText(/First server/)).not.toBeInTheDocument();
    fireEvent.click(test);
    expect(await screen.findByText(/Connected to Second server/)).toBeVisible();
  },
);
