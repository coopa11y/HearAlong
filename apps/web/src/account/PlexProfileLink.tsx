import { useEffect, useRef, useState } from "react";
import type { PlexLinkStart } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { PendingButton } from "../components/PendingButton.js";
import { StepError } from "../setup/SetupShell.js";

export function PlexProfileLink({
  listenerId,
  onVerified,
}: {
  listenerId: string | undefined;
  onVerified: (challenge: string) => void;
}) {
  const [link, setLink] = useState<PlexLinkStart>();
  const [pending, setPending] = useState<"start" | "check">();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
    },
    [],
  );

  async function run(action: "start" | "check", work: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const request = new AbortController();
    active.current = request;
    setPending(action);
    setError(null);
    setNotice("");
    onVerified("");
    try {
      await work(request.signal);
    } catch (reason) {
      if (!request.signal.aborted) {
        setError(reason instanceof Error ? reason.message : "Plex sign-in could not be checked.");
      }
    } finally {
      if (active.current === request) {
        active.current = null;
        setPending(undefined);
      }
    }
  }

  function start() {
    return run("start", async signal => {
      setLink(undefined);
      const candidate = await setupApi.startPlexLink(listenerId, signal);
      if (signal.aborted) return;
      const url = new URL(candidate.url);
      if (url.origin !== "https://app.plex.tv" || url.pathname !== "/auth" || url.username || url.password)
        throw new Error("Plex sign-in returned an invalid address.");
      setLink(candidate);
      setNotice("Sign-in is ready. Open Plex sign-in, then return here to check it.");
    });
  }

  function check() {
    if (!link) return;
    return run("check", async signal => {
      const result = await setupApi.checkPlexLink(link.challenge, listenerId, signal);
      if (signal.aborted) return;
      if (result.status === "verified") {
        onVerified(link.challenge);
        setNotice(`Verified Plex profile: ${result.profileName}. Save to link it to this HearAlong account.`);
      } else setNotice("Plex sign-in is not complete. Finish in the Plex tab, then check again.");
    });
  }

  return (
    <>
      <p>
        Use the listener's Plex account. They sign in on Plex once to approve this link; their Plex password is never
        entered in HearAlong.
      </p>
      <div className="settings-section-actions">
        <PendingButton
          className="setup-secondary"
          pending={pending === "start"}
          blocked={pending === "check"}
          pendingLabel="Preparing Plex sign-in…"
          onClick={() => void start()}
        >
          Prepare Plex sign-in
        </PendingButton>
        {link ? (
          <>
            <a href={link.url} target="_blank" rel="noopener noreferrer">
              Open Plex sign-in (opens in a new tab)
            </a>
            <PendingButton
              className="setup-secondary"
              pending={pending === "check"}
              blocked={pending === "start"}
              pendingLabel="Checking Plex sign-in…"
              onClick={() => void check()}
            >
              Check Plex sign-in
            </PendingButton>
          </>
        ) : null}
      </div>
      <p role="status">{notice}</p>
      <StepError message={error} />
    </>
  );
}
