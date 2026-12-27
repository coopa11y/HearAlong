import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ArrConnectionForm } from "./ArrConnectionForm.js";
import { arrIntegrations } from "./arrConnectionLabels.js";
import { initialConnectionState, reconcileConnectionStatus } from "./arrConnectionState.js";

afterEach(cleanup);

it("announces the conflicting inventory and offers a way to keep it", () => {
  const state = reconcileConnectionStatus(
    {
      ...initialConnectionState,
      pending: { revision: "verified", stage: "claimed", editor: { id: 1, removing: false } },
    },
    {
      editable: true,
      connections: [],
      lastResult: { revision: "verified", result: "rejected", inventoryConflict: "sonarr" },
    },
  );
  expect(state.error).toContain("Sonarr");
  expect(state.error).toContain("restore the original pair");
  expect(state.completion?.expectedRevision).toBe("verified");
});

it("requires a new decision when the pair or verified revision changes", async () => {
  const integration = arrIntegrations[0];
  const connections = integration.roles.map(role => ({
    role,
    endpoint: `https://${role}.invalid`,
    libraryRoot: "/movies",
  }));
  const save = vi.fn(async () => true);
  const form = (revision: string | null) => (
    <ArrConnectionForm
      connections={connections}
      integration={integration}
      busy={false}
      canTest={true}
      inventoryConflict={revision}
      onSave={save}
      onReset={() => {}}
    />
  );
  const view = render(form(null));
  expect(screen.queryByRole("checkbox")).toBeNull();
  view.rerender(form("conflict"));
  const decision = screen.getByRole("checkbox", { name: "Start a fresh Radarr inventory on save" });
  expect(decision).not.toBeChecked();
  expect(decision).toHaveAccessibleDescription(/does not delete files, clear search history or request searches/);
  fireEvent.click(decision);
  view.rerender(form("replacement"));
  expect(decision).not.toBeChecked();
  fireEvent.click(decision);
  fireEvent.change(screen.getByLabelText("Primary Radarr library root inside this instance"), {
    target: { value: "/new" },
  });
  expect(decision).not.toBeChecked();
  fireEvent.click(decision);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  });
  expect(save).toHaveBeenCalledWith(
    expect.objectContaining({ primary_radarr: expect.objectContaining({ libraryRoot: "/new" }) }),
    true,
  );
  expect(decision).not.toBeChecked();
});
