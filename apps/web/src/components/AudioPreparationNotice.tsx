import { useRef, useState } from "react";
import type { AudioPreparationStatus } from "@hearalong/shared";
import { NotificationIcon } from "./Icons.js";
import { PreparationIssuesDialog } from "./PreparationIssuesDialog.js";

export function AudioPreparationNotice({
  status,
  onRetry,
  onOpenSettings,
}: {
  status: AudioPreparationStatus | null;
  onRetry: (id: string) => Promise<void>;
  onOpenSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (!status || (!status.reviewRequired && !open)) return null;

  return (
    <>
      {status.reviewRequired ? (
        <div className="preparation-notification-item">
          <button
            ref={triggerRef}
            className="preparation-notification"
            type="button"
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            <NotificationIcon />
            <span className="sr-only">
              Companion preparation needs attention: {status.reviewRequired}{" "}
              {status.reviewRequired === 1 ? "item" : "items"}
            </span>
            <span className="notification-count" aria-hidden="true">
              {status.reviewRequired}
            </span>
          </button>
        </div>
      ) : null}
      {open ? (
        <PreparationIssuesDialog
          status={status}
          onRetry={onRetry}
          onClose={() => setOpen(false)}
          onOpenSettings={() => {
            setOpen(false);
            onOpenSettings();
          }}
          returnFocusRef={triggerRef}
        />
      ) : null}
    </>
  );
}
