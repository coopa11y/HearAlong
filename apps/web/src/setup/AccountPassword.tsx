import { useRef } from "react";
import { useSettingsSave } from "./useSettingsSave.js";
import { PasswordInput } from "./PasswordInput.js";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";

export function AccountPassword() {
  const form = useRef<HTMLFormElement>(null);
  const save = useSettingsSave(async () => {
    if (!form.current) return;
    const values = new FormData(form.current);
    await setupApi.changePassword(String(values.get("current") ?? ""), String(values.get("password") ?? ""));
    form.current?.reset();
  });
  return (
    <form ref={form} {...save.form}>
      <label className="setup-field">
        Current password
        <PasswordInput readOnly={save.actions.busy} name="current" autoComplete="current-password" required />
      </label>
      <label className="setup-field">
        New password
        <PasswordInput
          readOnly={save.actions.busy}
          name="password"
          autoComplete="new-password"
          minLength={12}
          maxLength={1024}
          required
        />
      </label>
      <p>Changing your password signs out your other devices.</p>
      <StepError message={save.error} />
      <SetupActions
        primaryLabel="Save new password"
        {...save.actions}
        savedMessage="Password updated."
        reset={{
          section: "the password form",
          restore: () => {
            form.current?.reset();
            save.reset();
          },
        }}
      />
    </form>
  );
}
