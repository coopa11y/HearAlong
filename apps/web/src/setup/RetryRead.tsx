import { useLayoutEffect, useRef, useState } from "react";
import { PendingButton } from "../components/PendingButton.js";

/** Retain keyboard position during a retry. On success, continue in this section
 * only if the user hasn't already moved to another control. */
export function RetryRead({
  subject,
  failed,
  loaded,
  retry,
  destination,
}: {
  subject: string;
  failed: boolean;
  loaded: boolean;
  retry: () => void;
  destination: string;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [requested, setRequested] = useState(false);
  useLayoutEffect(() => {
    if (!requested || !loaded) return;
    const target = button.current;
    if (target && document.activeElement === target) {
      target.closest("section, dialog")?.querySelector<HTMLElement>(destination)?.focus();
    }
    setRequested(false);
  }, [requested, loaded, destination]);

  if (!failed && !requested) return null;
  return (
    <PendingButton
      ref={button}
      className="setup-secondary"
      pending={!failed}
      pendingLabel={`Retrying ${subject}…`}
      onClick={() => {
        setRequested(true);
        retry();
      }}
    >{`Retry ${subject}`}</PendingButton>
  );
}
