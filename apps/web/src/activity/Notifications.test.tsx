import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ActivityNotification } from "@hearalong/shared";
import { Notifications } from "./Notifications.js";
import { useNotifications } from "./useNotifications.js";

const shared: ActivityNotification = {
  id: "a".repeat(64),
  title: "Library refresh failed",
  scope: "installation",
  scopeLabel: "Den",
  occurredAt: "2026-01-01T12:00:00Z",
  message: "Check the connection.",
  serverId: "den",
  section: "library",
};
const personal: ActivityNotification = {
  ...shared,
  id: "b".repeat(64),
  title: "Review settings",
  scope: "personal",
  scopeLabel: "Your account",
};
const newer = { ...shared, id: "c".repeat(64), title: "New incident" };
const allAdmins = "Acknowledge for all admins: Library refresh failed, Den";
const justMe = "Dismiss for me: Review settings, Your account";
const action = (name: string) => screen.getByRole("button", { name });
const noContent = (status = 204) => new Response(null, { status });

function deferred() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(finish => {
    resolve = finish;
  });
  return { promise, resolve };
}

function Panel() {
  const notifications = useNotifications(true);
  return <Notifications notifications={notifications} openActivity={vi.fn()} />;
}

async function openPanel(
  items: ActivityNotification[],
  post: (url: string) => Promise<Response>,
  refresh = async () => Response.json(items),
) {
  let first = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") return post(url);
      if (!first) return refresh();
      first = false;
      return Response.json(items);
    }),
  );
  render(<Panel />);
  const trigger = await screen.findByRole("button", { name: /Notifications, / });
  trigger.focus();
  await act(async () => {
    fireEvent.click(trigger);
  });
  expect(action("Close")).toHaveFocus();
  return trigger;
}

function acknowledge(name: string) {
  const button = action(name);
  button.focus();
  fireEvent.click(button);
  return button;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("names the audience before each action and moves to the next issue, then Close", async () => {
  const post = vi.fn(async () => noContent());
  const trigger = await openPanel([shared, personal], post);
  expect(action(allAdmins)).toHaveTextContent("Acknowledge for all admins");
  expect(action(justMe)).toHaveTextContent("Dismiss for me");
  acknowledge(allAdmins);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Acknowledged for all administrators."));
  expect(action("View activity: Review settings, Your account")).toHaveFocus();
  expect(post).toHaveBeenNthCalledWith(1, `/api/activity/notifications/${shared.id}/acknowledge`);
  acknowledge(justMe);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Dismissed for you."));
  expect(post).toHaveBeenNthCalledWith(2, `/api/activity/notifications/${personal.id}/acknowledge`);
  expect(screen.getByText("Nothing needs attention.")).toBeVisible();
  expect(action("Close")).toHaveFocus();
  fireEvent.click(action("Close"));
  expect(trigger).toHaveFocus();
});

it("a concurrent resolution removes only the gone issue and does not claim a successful acknowledgement", async () => {
  await openPanel([shared, personal], async () => noContent(404));
  acknowledge(allAdmins);
  await screen.findByText("This notification was already resolved or dismissed.");
  expect(screen.queryByText("Acknowledged for all administrators.")).toBeNull();
  expect(screen.queryByRole("button", { name: allAdmins })).toBeNull();
  expect(action("View activity: Review settings, Your account")).toHaveFocus();
  expect(action(justMe)).toBeEnabled();
});

it("keeps a failed dismissal focused, actionable and visible until a retry succeeds", async () => {
  const post = vi.fn(async () => noContent()).mockResolvedValueOnce(noContent(503));
  await openPanel([personal], post);
  const button = acknowledge(justMe);
  await screen.findByText("Could not dismiss this notification. Try again.");
  expect(button).toHaveFocus();
  expect(button).not.toHaveAttribute("aria-disabled");
  fireEvent.click(button);
  await screen.findByText("Dismissed for you.");
  expect(post).toHaveBeenCalledTimes(2);
  expect(action("Close")).toHaveFocus();
});

it("blocks duplicate posts without stealing focus from a user who moved on", async () => {
  const pending = deferred();
  const post = vi.fn(() => pending.promise);
  await openPanel([shared, personal], post);
  const button = acknowledge(allAdmins);
  expect(button).toHaveFocus();
  expect(button).toHaveAttribute("aria-busy", "true");
  expect(action(justMe)).toHaveAttribute("aria-disabled", "true");
  fireEvent.click(button);
  fireEvent.click(action(justMe));
  expect(post).toHaveBeenCalledOnce();
  action("Close").focus();
  await act(async () => pending.resolve(noContent()));
  expect(action("Close")).toHaveFocus();
  expect(action(justMe)).not.toHaveAttribute("aria-disabled");
});

it("keeps a new incident in a slow refresh without resurrecting a dismissed one", async () => {
  const read = deferred();
  await openPanel(
    [shared, personal],
    async () => noContent(),
    () => read.promise,
  );
  acknowledge(allAdmins);
  await screen.findByText("Acknowledged for all administrators.");
  await act(async () => read.resolve(Response.json([newer, shared, personal])));
  expect(screen.getByText("New incident")).toBeVisible();
  expect(screen.queryByRole("button", { name: allAdmins })).toBeNull();
  expect(action("View activity: Review settings, Your account")).toHaveFocus();
});

it("follows the focused row if the list grows above it before acknowledgement", async () => {
  const read = deferred();
  const pending = deferred();
  await openPanel(
    [shared, personal],
    () => pending.promise,
    () => read.promise,
  );
  acknowledge(allAdmins);
  await act(async () => read.resolve(Response.json([newer, shared, personal])));
  expect(action(allAdmins)).toHaveFocus();
  await act(async () => pending.resolve(noContent()));
  expect(action("View activity: Review settings, Your account")).toHaveFocus();
  expect(screen.getByText("New incident")).toBeVisible();
});

it("StrictMode starts a replacement read immediately and ignores the aborted response", async () => {
  const abandoned = deferred();
  const fetcher = vi
    .fn(async (_url: string, _options?: RequestInit) => Response.json([personal]))
    .mockReturnValueOnce(abandoned.promise);
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(() => useNotifications(true), { wrapper: StrictMode });
  await waitFor(() => expect(result.current.state).toBe("ready"));
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(result.current.items).toEqual([personal]);
  await act(async () => abandoned.resolve(Response.json([shared])));
  expect(result.current.items).toEqual([personal]);
});
