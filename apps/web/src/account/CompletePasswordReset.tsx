import { useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { setupApi } from "../api/setupApi.js";
import { PendingButton } from "../components/PendingButton.js";
import { StepError } from "../setup/SetupShell.js";

export function CompletePasswordReset({ onFinished }: { onFinished: () => Promise<void> }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [operation, setOperation] = useState<"save" | "logout">();
  const busy = Boolean(operation);
  const [error, setError] = useState<string | null>(null);
  useLayoutEffect(() => {
    heading.current?.focus();
  }, []);

  async function run(name: "save" | "logout", action: () => Promise<void>) {
    if (busy) return;
    setOperation(name);
    setError(null);
    try {
      await action();
      await onFinished();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete password recovery.");
    } finally {
      setOperation(undefined);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get("password") ?? "");
    if (password !== fields.get("confirmation")) {
      setError("The passwords do not match.");
      return;
    }
    void run("save", () => setupApi.completePasswordReset(password));
  }

  return (
    <main className="owner-login-page">
      <section className="setup-surface" aria-labelledby="reset-title">
        <form className="owner-login-form" onSubmit={submit} onChange={() => setError(null)}>
          <h1 id="reset-title" tabIndex={-1} ref={heading}>
            Choose your personal password
          </h1>
          <p>Set a password before accessing HearAlong. You’ll sign in again after saving it.</p>
          <label className="setup-field">
            <span>New password</span>
            <input
              readOnly={busy}
              name="password"
              type="password"
              autoComplete="new-password"
              required
              minLength={12}
              maxLength={1024}
            />
          </label>
          <label className="setup-field">
            <span>Confirm new password</span>
            <input
              readOnly={busy}
              name="confirmation"
              type="password"
              autoComplete="new-password"
              required
              maxLength={1024}
            />
          </label>
          <StepError message={error} />
          <PendingButton
            type="submit"
            className="setup-primary"
            pending={operation === "save"}
            blocked={busy}
            pendingLabel="Saving password…"
          >
            Save password
          </PendingButton>
          <PendingButton
            className="setup-text-button"
            pending={operation === "logout"}
            blocked={busy}
            pendingLabel="Signing out…"
            onClick={() => void run("logout", setupApi.logout)}
          >
            Sign out
          </PendingButton>
        </form>
      </section>
    </main>
  );
}
