import { useRef, useState } from "react";
import type { ActivityNotification } from "@hearalong/shared";
import { NotificationIcon } from "../components/Icons.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import type { useNotifications } from "./useNotifications.js";
import { PendingButton, WorkingLabel } from "../components/PendingButton.js";

export function Notifications({ notifications, openActivity }: {
  notifications: ReturnType<typeof useNotifications>;
  openActivity: (notification: ActivityNotification) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<string>();
  const [feedback, setFeedback] = useState("");

  async function acknowledge(item: ActivityNotification) {
    if (pending) return;
    setPending(item.id);
    setFeedback("");
    try {
      await notifications.acknowledge(item.id);
      setFeedback(item.scope === "installation" ? "Acknowledged for all administrators." : "Acknowledged for you.");
      message.current?.focus();
    } catch (error) { setFeedback(error instanceof Error ? error.message : "Could not acknowledge the notification."); }
    finally { setPending(undefined); }
  }

  return <>
    <button type="button" ref={trigger} className="preparation-notification" aria-haspopup="dialog"
      aria-label={notifications.items.length ? `Notifications, ${notifications.items.length} need attention` : "Notifications"}
      onClick={() => { setFeedback(""); setOpen(true); void notifications.refresh(); }}>
      <NotificationIcon />
      {notifications.items.length ? <span className="notification-count" aria-hidden="true">{notifications.items.length}</span> : null}
    </button>
    {open ? <SettingsDialog title="Notifications" onClose={() => setOpen(false)} returnFocusRef={trigger}>
      {notifications.state === "loading" ? <p><WorkingLabel>Checking notifications…</WorkingLabel></p> : null}
      {notifications.state === "unavailable" ? <p>Notification status is unavailable. Check Server activity.</p> : null}
      {notifications.state === "ready" && !notifications.items.length ? <p>Nothing needs attention.</p> : null}
      <p tabIndex={-1} ref={message} role="status">{feedback}</p>
      <ul className="preparation-issue-list">{notifications.items.map(item => <li key={item.id}>
        <div><strong>{item.title}</strong><p>{item.scopeLabel} · <time dateTime={item.occurredAt}>{new Date(item.occurredAt).toLocaleString()}</time></p>
          <p>{item.message}</p></div>
        <button type="button" className="setup-secondary" aria-label={`View activity: ${item.title}, ${item.scopeLabel}`}
          onClick={() => { setOpen(false); openActivity(item); }}>View activity</button>
        <PendingButton className="setup-secondary" aria-label={`Acknowledge: ${item.title}, ${item.scopeLabel}`}
          pending={pending === item.id} blocked={pending !== undefined} pendingLabel="Acknowledging…"
          onClick={() => void acknowledge(item)}>Acknowledge</PendingButton>
      </li>)}</ul>
    </SettingsDialog> : null}
  </>;
}
