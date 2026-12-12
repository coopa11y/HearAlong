import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { setupApi } from "../api/setupApi.js";
import { StepError } from "../setup/SetupShell.js";

export function CompletePasswordReset({ onFinished }: { onFinished: () => Promise<void> }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await action(); await onFinished(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not complete password recovery."); }
    finally { setBusy(false); }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get("password") ?? "");
    if (password !== fields.get("confirmation")) { setError("The passwords do not match."); return; }
    void run(() => setupApi.completePasswordReset(password));
  }

  return <main className="owner-login-page">
    <section className="setup-surface" aria-labelledby="reset-title">
      <form className="owner-login-form" onSubmit={submit}>
        <h1 id="reset-title" tabIndex={-1} ref={heading}>Choose your personal password</h1>
        <p>Set a password before accessing HearAlong. You’ll sign in again after saving it.</p>
        <label className="setup-field"><span>New password</span><input name="password" type="password" autoComplete="new-password" required minLength={12} maxLength={1024} /></label>
        <label className="setup-field"><span>Confirm new password</span><input name="confirmation" type="password" autoComplete="new-password" required maxLength={1024} /></label>
        <StepError message={error} />
        <button type="submit" className="setup-primary" disabled={busy}>Save password</button>
        <button type="button" className="setup-text-button" disabled={busy} onClick={() => void run(setupApi.logout)}>Sign out</button>
      </form>
    </section>
  </main>;
}
