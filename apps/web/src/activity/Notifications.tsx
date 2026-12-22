import { notificationLabel } from "../messages.js";
import { useLayoutEffect, useRef, useState } from "react";
import type { ActivityNotification } from "@hearalong/shared";
import { NotificationIcon } from "../components/Icons.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import type { useNotifications } from "./useNotifications.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

export function Notifications({
  notifications,
  openActivity,
}: {
  notifications: ReturnType<typeof useNotifications>;
  openActivity: (notification: ActivityNotification) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const focusedIssue = useRef<{ id: string; index: number } | null>(null);
  const request = useRef(false);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string>();
  const [feedback, setFeedback] = useState("");

  useLayoutEffect(() => {
    const active = focusedIssue.current;
    if (!active || !list.current) return;
    const index = notifications.items.findIndex(item => item.id === active.id);
    if (index !== -1) {
      // Newer issues can arrive above the focused row while a request is in flight.
      active.index = index;
      return;
    }
    focusedIssue.current = null;
    if (document.activeElement !== document.body) return;
    const next = list.current.children[Math.min(active.index, list.current.children.length - 1)];
    const target =
      next?.querySelector("button") ??
      list.current.closest("dialog")?.querySelector<HTMLButtonElement>(".dialog-close");
    target?.focus();
  }, [notifications.items]);

  async function acknowledge(item: ActivityNotification) {
    if (request.current) return;
    request.current = true;
    setPending(item.id);
    setFeedback("");
    try {
      const changed = await notifications.acknowledge(item.id);
      setFeedback(
        !changed
          ? "This notification was already resolved or dismissed."
          : item.scope === "installation"
            ? "Acknowledged for all administrators."
            : "Dismissed for you.",
      );
    } catch {
      setFeedback(
        item.scope === "installation"
          ? "Could not acknowledge this notification. Try again."
          : "Could not dismiss this notification. Try again.",
      );
    } finally {
      request.current = false;
      setPending(undefined);
    }
  }

  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="preparation-notification"
        aria-haspopup="dialog"
        aria-label={notificationLabel(notifications.items.length)}
        onClick={() => {
          setFeedback("");
          setOpen(true);
          void notifications.refresh();
        }}
      >
        <NotificationIcon />
        {notifications.items.length ? (
          <span className="notification-count" aria-hidden="true">
            {notifications.items.length}
          </span>
        ) : null}
      </button>
      {open ? (
        <SettingsDialog
          title="Notifications"
          onClose={() => {
            focusedIssue.current = null;
            setOpen(false);
          }}
          returnFocusRef={trigger}
        >
          {notifications.state === "loading" ? (
            <p>
              <WorkingLabel>Checking notifications…</WorkingLabel>
            </p>
          ) : null}
          {notifications.state === "unavailable" ? (
            <p>Notification status is unavailable. Check Server activity.</p>
          ) : null}
          {notifications.state === "ready" && !notifications.items.length ? <p>Nothing needs attention.</p> : null}
          <p role="status">{feedback}</p>
          <ul ref={list} className="preparation-issue-list">
            {notifications.items.map((item, index) => {
              const action = item.scope === "installation" ? "Acknowledge for all admins" : "Dismiss for me";
              return (
                <li
                  key={item.id}
                  onFocus={() => {
                    focusedIssue.current = { id: item.id, index };
                  }}
                  onBlur={event => {
                    if (event.relatedTarget) focusedIssue.current = null;
                  }}
                >
                  <div>
                    <strong>{item.title}</strong>
                    <p>
                      {item.scopeLabel} ·{" "}
                      <time dateTime={item.occurredAt}>{new Date(item.occurredAt).toLocaleString()}</time>
                    </p>
                    <p>{item.message}</p>
                  </div>
                  <button
                    type="button"
                    className="setup-secondary"
                    aria-label={`View activity: ${item.title}, ${item.scopeLabel}`}
                    onClick={() => {
                      setOpen(false);
                      openActivity(item);
                    }}
                  >
                    View activity
                  </button>
                  <PendingButton
                    className="setup-secondary"
                    aria-label={`${action}: ${item.title}, ${item.scopeLabel}`}
                    pending={pending === item.id}
                    blocked={pending !== undefined}
                    pendingLabel={item.scope === "installation" ? "Acknowledging…" : "Dismissing…"}
                    onClick={() => void acknowledge(item)}
                  >
                    {action}
                  </PendingButton>
                </li>
              );
            })}
          </ul>
        </SettingsDialog>
      ) : null}
    </>
  );
}
