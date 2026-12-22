import { useRef, useState } from "react";
import type { AudioPreparationStatus } from "@hearalong/shared";
import { PreparationIssuesDialog } from "../components/PreparationIssuesDialog.js";

export function PreparationIssuesNotice({
  status,
  onRetry,
}: {
  status: AudioPreparationStatus | null;
  onRetry: (id: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const count = status?.reviewRequired ?? 0;
  return (
    <>
      {count > 0 ? (
        <section className="preparation-status activity-attention" aria-labelledby="activity-attention-title">
          <div>
            <h3 id="activity-attention-title">Needs attention</h3>
            <p>{count === 1 ? "1 preparation issue" : `${count} preparation issues`}</p>
          </div>
          <button
            ref={opener}
            type="button"
            className="setup-secondary"
            aria-haspopup="dialog"
            onClick={() => setOpen(true)}
          >
            View preparation issues
          </button>
        </section>
      ) : null}
      {open && status ? (
        <PreparationIssuesDialog
          status={status}
          onRetry={onRetry}
          onClose={() => setOpen(false)}
          returnFocusRef={opener}
        />
      ) : null}
    </>
  );
}
