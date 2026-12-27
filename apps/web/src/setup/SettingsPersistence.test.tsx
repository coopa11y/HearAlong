import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { connection, json, renderSettings, status } from "./settingsTestSupport.js";
import { useSetupStatus } from "./useSetupStatus.js";
import { AccessStep } from "./AccessStep.js";
import { MediaPathsStep } from "./MediaPathsStep.js";
import { PreparationPluginSettings } from "./PreparationPluginSettings.js";
import { PlaybackSettings } from "./PlaybackSettings.js";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function holdSave() {
  let finish!: (result: Response) => void;
  const request = new Promise<Response>(resolve => {
    finish = resolve;
  });
  const write = vi.fn((_input: string, _init?: RequestInit) => request);
  vi.stubGlobal("fetch", write);
  return { write, finish };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const edit = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

describe("submitted settings and newer drafts", () => {
  it.each([true, false])(
    "preserves a delayed schedule draft and resets to the last acknowledged value (success: %s)",
    async success => {
      const { write, finish } = holdSave();
      renderSettings("library");
      edit("Automatic refresh", "60");
      fireEvent.click(button("Save changes"));
      fireEvent.click(button("Save changes"));
      expect(write).toHaveBeenCalledOnce();
      expect(JSON.parse(String(write.mock.calls[0]?.[1]?.body))).toEqual({ refreshIntervalMinutes: 60 });
      edit("Automatic refresh", "1440");
      fireEvent.click(button("Library refresh"));
      fireEvent.click(screen.getByRole("tab", { name: "Companion audio" }));
      await act(async () =>
        finish(
          success
            ? json({ ...status, draft: { ...status.draft, library: { refreshIntervalMinutes: 60 } } })
            : json({ error: "Unavailable" }, 503),
        ),
      );
      fireEvent.click(screen.getByRole("tab", { name: "Library" }));
      const disclosure = button("Library refresh");
      if (disclosure.getAttribute("aria-expanded") !== "true") fireEvent.click(disclosure);
      expect(screen.getByLabelText("Automatic refresh")).toHaveValue("1440");
      expect(screen.queryByText("Refresh schedule saved for all servers.")).toBeNull();
      expect(screen.getByText(success ? /Newer edits are not saved/ : /earlier save failed/)).toBeVisible();
      fireEvent.click(button("Reset changes to the library refresh schedule"));
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Reset changes" }));
      expect(screen.getByLabelText("Automatic refresh")).toHaveValue(success ? "60" : "360");
    },
  );

  it.each(["playback", "access", "media", "preparation"])(
    "does not confirm an unsubmitted %s change",
    async section => {
      const { finish } = holdSave();
      const notify = vi.fn();
      if (section === "playback") {
        render(<PlaybackSettings initial={status.draft.playback} onSaved={notify} />);
        fireEvent.click(button("Save playback preferences"));
        edit("Preferred companion track type", "description");
      } else if (section === "access") {
        render(
          <AccessStep
            options={connection}
            initialUserId="owner"
            initialAllowAll
            initialDevices={[]}
            onComplete={notify}
          />,
        );
        fireEvent.click(button("Save changes"));
        fireEvent.click(screen.getByRole("checkbox", { name: /Allow every/ }));
      } else if (section === "media") {
        render(<MediaPathsStep options={connection} saved={status.draft.mediaPaths} onComplete={notify} />);
        fireEvent.click(button("Save changes"));
        edit("Same folder inside HearAlong", "/media/new");
      } else {
        render(<PreparationPluginSettings initial={status.draft.companionAudio} onComplete={notify} />);
        fireEvent.click(button("Save preparation settings"));
        edit("Preparation language code", "spa");
      }
      finish(json(section === "media" ? { status } : section === "playback" ? status.draft.playback : status));
      expect(await screen.findByText("Newer edits are not saved.")).toBeVisible();
      expect(notify).toHaveBeenCalledOnce();
    },
  );

  it("retains editor focus across both responsive transitions but transfers the replaced navigation control", () => {
    let narrow = false;
    const callbacks = new Set<() => void>();
    vi.stubGlobal("matchMedia", () => ({
      matches: narrow,
      addEventListener: (_event: string, fn: () => void) => callbacks.add(fn),
      removeEventListener: (_event: string, fn: () => void) => callbacks.delete(fn),
    }));
    function resize(value: boolean) {
      act(() => {
        narrow = value;
        for (const fn of [...callbacks]) fn();
      });
    }
    renderSettings("library");
    const editor = screen.getByLabelText("Automatic refresh");
    editor.focus();
    resize(true);
    expect(editor).toHaveFocus();
    resize(false);
    expect(editor).toHaveFocus();
    screen.getByRole("tab", { name: "Library" }).focus();
    resize(true);
    expect(screen.getByLabelText("Settings section")).toHaveFocus();
    resize(false);
    expect(screen.getByRole("tab", { name: "Library" })).toHaveFocus();
  });

  it.each([1, 2, 3])("focuses the new pair and keeps the remaining folders when removing pair %i", index => {
    renderSettings("companion-audio");
    fireEvent.click(screen.getByRole("checkbox", { name: "Separate files I manage" }));
    const add = button("Add another path pair");
    const primary = () => screen.getAllByLabelText("Primary library folder inside HearAlong") as HTMLInputElement[];
    for (const value of [1, 2, 3]) {
      if (value > 1) {
        fireEvent.click(add);
        expect(primary().at(-1)).toHaveFocus();
      }
      fireEvent.change(primary()[value - 1]!, { target: { value: "/root-" + value } });
    }
    const remove = button("Remove path pair " + index);
    remove.focus();
    fireEvent.click(remove);
    expect(add).toHaveFocus();
    expect(primary().map(field => field.value)).toEqual([1, 2, 3].filter(i => i !== index).map(i => "/root-" + i));
    fireEvent.click(button("Remove path pair 2"));
    expect(add).toHaveFocus();
    expect(screen.queryByRole("button", { name: /Remove path pair/ })).toBeNull();
  });

  it("shows effective deployment paths but never posts them or preparation policy", async () => {
    const initial: SetupStatus = {
      ...status,
      workerPolicyPending: true,
      draft: {
        ...status.draft,
        companionAudio: {
          ...status.draft.companionAudio,
          source: "separate-library",
          pathMappingsOverride: "managed",
          pathMappings: [{ normalPath: "/media", companionPath: "/voice", readable: true }],
        },
      },
    };
    const save = vi.spyOn(setupApi, "saveAudioSources").mockResolvedValue(initial);
    renderSettings("companion-audio", vi.fn(), initial);
    expect(screen.getByText(/Settings saved locally/)).toBeVisible();
    const folder = screen.getByLabelText("Matching companion folder inside HearAlong");
    expect(folder).toHaveValue("/voice");
    expect(folder).toBeDisabled();
    expect(screen.getByText("HEARALONG_COMPANION_PATH_MAPPINGS")).toBeVisible();
    fireEvent.click(button("Save audio sources"));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith({
        source: "separate-library",
        sources: { embedded: false, prepared: true, separate: true },
      }),
    );
  });

  it("blocks an invalid primary deployment override without exposing editable fallback paths", () => {
    render(<MediaPathsStep options={connection} saved={[]} override="invalid" onComplete={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("HEARALONG_MEDIA_PATH_MAPPINGS");
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

it("refreshes only the pending worker flag after publication, without replacing a newer local profile", async () => {
  const pending = { ...status, workerPolicyPending: true };
  const read = vi
    .spyOn(setupApi, "status")
    .mockResolvedValueOnce(pending)
    .mockResolvedValue({ ...status, workerPolicyPending: false });
  const { result } = renderHook(useSetupStatus);
  await waitFor(() => expect(result.current.status?.workerPolicyPending).toBe(true));
  vi.useFakeTimers();
  act(() =>
    result.current.updateAccount(current => ({ ...current, account: { ...current.account!, avatarVersion: "new" } })),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(result.current.status?.workerPolicyPending).toBe(false);
  expect(result.current.status?.account?.avatarVersion).toBe("new");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(read).toHaveBeenCalledTimes(2);
});

describe("account-scoped update callbacks", () => {
  it.each([true, false])(
    "merges independent fields in either order and rejects late work after re-authentication (picture first: %s)",
    async pictureFirst => {
      vi.spyOn(setupApi, "status").mockResolvedValue(status);
      const { result } = renderHook(useSetupStatus);
      await waitFor(() => expect(result.current.status).toEqual(status));
      const prior = result.current.updateAccount;
      const picture = (current: SetupStatus) => ({
        ...current,
        account: { ...current.account!, avatarVersion: "changed" },
      });
      const playback = (current: SetupStatus) => ({
        ...current,
        draft: { ...current.draft, playback: { ...current.draft.playback, primaryLanguage: "spa" } },
      });
      act(() => {
        prior(pictureFirst ? picture : playback);
        prior(pictureFirst ? playback : picture);
      });
      expect(result.current.status?.account?.avatarVersion).toBe("changed");
      expect(result.current.status?.draft.playback.primaryLanguage).toBe("spa");
      act(() => {
        result.current.setStatus(null);
        result.current.setStatus(status);
        prior(picture);
        prior(playback);
      });
      expect(result.current.status).toEqual(status);
      act(() => {
        result.current.setStatus({ ...status, account: { ...status.account!, id: "new-account" } });
        prior(picture);
      });
      expect(result.current.status?.account?.avatarVersion).toBeUndefined();
    },
  );
});
