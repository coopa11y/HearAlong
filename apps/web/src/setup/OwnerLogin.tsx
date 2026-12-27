import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { setupApi, SetupRequestError } from "../api/setupApi.js";
import { StepError } from "./SetupShell.js";
import { SettingsDialog } from "./SettingsDialog.js";
import { PendingButton } from "../components/PendingButton.js";

export function OwnerLogin({
  onAuthenticated,
  standalone = false,
}: {
  status: SetupStatus;
  onAuthenticated: (status: SetupStatus) => void;
  standalone?: boolean;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [remember, setRemember] = useState(false);
  const [help, setHelp] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (standalone) usernameRef.current?.focus();
  }, [standalone]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await setupApi.login(username, password, remember);
      onAuthenticated(await setupApi.status());
    } catch (reason) {
      if (reason instanceof SetupRequestError && reason.status < 500) {
        setError(reason.message);
        if (reason.status === 401) passwordRef.current?.focus();
      } else {
        setError("Could not reach HearAlong. Check your connection and try again.");
      }
    } finally {
      setBusy(false);
    }
  }

  const form = (
    <form onSubmit={submit} className="owner-login-form">
      {standalone ? (
        <h1 id="owner-login-title">Sign in to HearAlong</h1>
      ) : (
        <h2 id="owner-login-title">Sign in to HearAlong</h2>
      )}
      <label className="setup-field">
        <span>Username</span>
        <input
          readOnly={busy}
          ref={usernameRef}
          name="username"
          autoComplete="username"
          value={username}
          maxLength={128}
          required
          onChange={event => setUsername(event.target.value)}
        />
      </label>
      <label className="setup-field">
        <span>Password</span>
        <input
          readOnly={busy}
          ref={passwordRef}
          name="password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={event => setPassword(event.target.value)}
          required
        />
      </label>
      <label>
        <input
          type="checkbox"
          disabled={busy}
          checked={remember}
          onChange={event => setRemember(event.target.checked)}
        />{" "}
        Stay signed in on this device
      </label>
      <StepError message={error} />
      <PendingButton className="setup-primary" type="submit" pending={busy} pendingLabel="Signing in…">
        Sign in
      </PendingButton>
      <button
        type="button"
        className="setup-text-button"
        aria-haspopup="dialog"
        onClick={event => {
          event.currentTarget.focus();
          setHelp(true);
        }}
      >
        Forgot your password?
      </button>
      <p className="owner-login-note">On a shared device, leave the checkbox off and sign out when you finish.</p>
    </form>
  );
  const recovery = help ? (
    <SettingsDialog title="Password recovery" onClose={() => setHelp(false)}>
      <p>Listeners: ask a HearAlong administrator for a temporary password.</p>
      <p>
        Administrators: ask the HearAlong owner. Owners: contact whoever manages the server to reset the owner password
        locally.
      </p>
      <p>Temporary passwords expire after 24 hours. Sign in with the temporary password, then choose a personal one.</p>
    </SettingsDialog>
  ) : null;

  if (!standalone)
    return (
      <>
        {form}
        {recovery}
      </>
    );
  return (
    <main className="owner-login-page">
      <section className="setup-surface" aria-labelledby="owner-login-title">
        {form}
      </section>
      {recovery}
    </main>
  );
}
