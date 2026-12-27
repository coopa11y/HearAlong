import { useLayoutEffect, useRef, useState } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { MediaServerNavigation } from "../components/MediaServerNavigation.js";
import { MediaServersContext } from "../components/mediaServersContext.js";
import { PendingButton } from "../components/PendingButton.js";

export function ListenerSetupPending({
  status,
  error,
  onRefresh,
  onSignedOut,
}: {
  status: SetupStatus;
  error: string | null;
  onRefresh: () => Promise<void>;
  onSignedOut: () => Promise<void>;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [action, setAction] = useState<"check" | "logout">();
  const [checked, setChecked] = useState(false);
  const [failure, setFailure] = useState<string>();
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  async function run(next: "check" | "logout") {
    if (action) return;
    setAction(next);
    setFailure(undefined);
    setChecked(false);
    try {
      if (next === "check") {
        await onRefresh();
        setChecked(true);
      } else {
        await setupApi.logout();
        await onSignedOut();
      }
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : "HearAlong could not sign out.");
    } finally {
      setAction(undefined);
    }
  }

  return (
    <main className="startup-state">
      <h1 ref={heading} tabIndex={-1}>
        Waiting for media server setup
      </h1>
      <p>Ask a HearAlong administrator to finish setting up this media server, then check again.</p>
      <div className="startup-actions">
        <PendingButton
          pending={action === "check"}
          blocked={Boolean(action)}
          pendingLabel="Checking…"
          onClick={() => void run("check")}
        >
          Check again
        </PendingButton>
        <MediaServersContext.Provider value={status.mediaServers}>
          <MediaServerNavigation />
        </MediaServersContext.Provider>
        <PendingButton
          pending={action === "logout"}
          blocked={Boolean(action)}
          pendingLabel="Signing out…"
          onClick={() => void run("logout")}
        >
          Sign out
        </PendingButton>
      </div>
      <p role="status">{checked && !error ? "Setup is still incomplete." : ""}</p>
      {failure || error ? <p role="alert">{failure || error}</p> : null}
    </main>
  );
}
