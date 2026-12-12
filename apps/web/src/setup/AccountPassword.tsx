import { useRef, useState, type FormEvent } from "react";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";

export function AccountPassword() {
  const form = useRef<HTMLFormElement>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const values = new FormData(form);
    setSaved(false);
    setError(null);
    setBusy(true);
    try {
      await setupApi.changePassword(String(values.get("current") ?? ""), String(values.get("password") ?? ""));
      form.reset();
      setSaved(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not change the password.");
    } finally { setBusy(false); }
  }
  return <form ref={form} onSubmit={submit} onChange={() => setSaved(false)}>
      <label className="setup-field">Current password<input name="current" type="password" autoComplete="current-password" required /></label>
      <label className="setup-field">New password<input name="password" type="password" autoComplete="new-password" minLength={12} maxLength={1024} required /></label>
      <p>Changing your password signs out your other devices.</p>
      <StepError message={error} />
      <SetupActions primaryLabel="Save new password" busy={busy} saved={saved} savedMessage="Password updated."
        reset={{ section: "the password form", restore: () => {
          form.current?.reset(); setSaved(false); setError(null);
        } }} />
    </form>;
}
