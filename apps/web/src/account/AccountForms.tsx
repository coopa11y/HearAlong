import { useState, type FormEvent } from "react";
import type { AccountRole, MediaConnectionResult, ManagedAccount } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SettingsDisclosure } from "../setup/SettingsDisclosure.js";
import { StepError } from "../setup/SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";
import { useListenerGrant } from "./useListenerGrant.js";
import { PasswordInput } from "../setup/PasswordInput.js";
import { ListenerAccessFields } from "./ListenerAccessFields.js";
import { accountProblem, takeOwnerPassword, useAccountActions } from "./useAccountActions.js";

function OwnerConfirmation() {
  return (
    <label className="setup-field">
      Current owner password
      <PasswordInput name="currentOwnerPassword" maxLength={1024} required autoComplete="current-password" />
    </label>
  );
}

export function CreateAccount({
  canCreateAdmin,
  providerName,
  serverLabel,
  options,
  onCreated,
  plex,
}: {
  canCreateAdmin: boolean;
  providerName: string;
  serverLabel: string;
  options: MediaConnectionResult | null;
  plex: boolean;
  onCreated: (value: ManagedAccount) => void;
}) {
  const [role, setRole] = useState<AccountRole>("listener");
  const grant = useListenerGrant(plex, options, "profile");
  const blocked = role === "listener" && grant.blocked;
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    setError(null);
    setBusy(true);
    try {
      const account = await setupApi.createAccount({
        username: String(fields.get("username") ?? ""),
        password: String(fields.get("password") ?? ""),
        role,
        ...(role === "listener" ? grant.selected(fields) : { currentOwnerPassword: takeOwnerPassword(form) }),
      });
      form.reset();
      setRole("listener");
      grant.reset("profile");
      onCreated(account);
    } catch (reason) {
      setError(accountProblem(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} data-settings-draft={busy ? "saving" : undefined} onChange={() => setError(null)}>
      <fieldset className="setup-fields" disabled={busy}>
        <legend className="sr-only">Account details</legend>
        <label className="setup-field">
          New username
          <input name="username" minLength={2} maxLength={64} required autoComplete="off" />
        </label>
        <label className="setup-field">
          New password
          <PasswordInput name="password" minLength={12} maxLength={1024} required autoComplete="new-password" />
        </label>
        {canCreateAdmin ? (
          <label className="setup-field">
            Role
            <select
              value={role}
              onChange={event => {
                grant.reset("profile");
                setRole(event.target.value === "admin" ? "admin" : "listener");
              }}
            >
              <option value="listener">Listener</option>
              <option value="admin">Administrator</option>
            </select>
          </label>
        ) : null}
        {role === "listener" ? (
          <>
            <p>Grant applies to: {serverLabel}</p>
            <ListenerAccessFields {...grant.fields} providerName={providerName} />
          </>
        ) : (
          <>
            <p>
              Administrators can change server settings and control playback. Confirm your owner password to create one.
            </p>
            <OwnerConfirmation />
          </>
        )}
      </fieldset>
      <StepError message={error} />
      <PendingButton
        className="setup-primary"
        type="submit"
        pending={busy}
        blocked={blocked}
        pendingLabel="Creating account…"
      >
        Create account
      </PendingButton>
    </form>
  );
}

export function RelinkListener({
  account,
  options,
  providerName,
  onChanged,
  plex,
}: {
  account: ManagedAccount;
  options: MediaConnectionResult | null;
  providerName: string;
  plex: boolean;
  onChanged: (row: ManagedAccount, message: string) => void;
}) {
  const grant = useListenerGrant(plex, options, account.embyDeviceId ? "device" : "profile");
  const { blocked } = grant;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    setBusy(true);
    setError(null);
    try {
      const row = await setupApi.linkListener(account.id, grant.selected(new FormData(event.currentTarget)));
      onChanged(row, `Linked ${row.username} to ${providerName}. They must sign in again.`);
      grant.reset();
    } catch (reason) {
      setError(accountProblem(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <SettingsDisclosure headingLevel={4} title={`Change playback access for ${account.username}`}>
      <form onSubmit={submit} data-settings-draft={busy ? "saving" : undefined} onChange={() => setError(null)}>
        <fieldset className="setup-fields" disabled={busy}>
          <legend className="sr-only">Playback access</legend>
          <ListenerAccessFields {...grant.fields} providerName={providerName} listenerId={account.id} />
        </fieldset>
        <StepError message={error} />
        <PendingButton
          type="submit"
          className="setup-primary"
          pending={busy}
          blocked={blocked}
          pendingLabel="Saving listener access…"
        >
          Save listener access
        </PendingButton>
      </form>
    </SettingsDisclosure>
  );
}

export function AccountActions({
  account,
  remembered,
  onChanged,
}: {
  account: ManagedAccount;
  remembered: boolean;
  onChanged: (account: ManagedAccount, message: string) => void;
}) {
  const { operation, busy, error, clearError, toggleEnabled, reset, enableAdministrator } = useAccountActions(
    account,
    onChanged,
  );
  return (
    <div data-settings-draft={busy ? "saving" : undefined}>
      {account.role === "admin" && !account.enabled ? (
        <SettingsDisclosure headingLevel={4} title={`Enable ${account.username}`}>
          <form onSubmit={enableAdministrator}>
            <OwnerConfirmation />
            <PendingButton
              type="submit"
              className="setup-secondary"
              pending={operation === "status"}
              blocked={busy}
              pendingLabel="Enabling administrator…"
            >{`Confirm enabling ${account.username}`}</PendingButton>
          </form>
        </SettingsDisclosure>
      ) : (
        <PendingButton
          className="setup-secondary"
          pending={operation === "status"}
          blocked={busy}
          pendingLabel="Updating account…"
          onClick={() => void toggleEnabled()}
        >
          {`${account.enabled ? "Disable" : "Enable"} ${account.username} on all servers`}
        </PendingButton>
      )}
      <SettingsDisclosure headingLevel={4} title={`Reset password for ${account.username} on all servers`}>
        <form onSubmit={reset} onChange={clearError}>
          <fieldset className="setup-fields" disabled={busy}>
            <legend className="sr-only">Password details</legend>
            <p>
              Share this temporary password privately. It expires after 24 hours, and {account.username} must change it
              before using HearAlong.
            </p>
            {account.temporaryPasswordExpiresAt ? (
              <p>
                Current temporary password deadline: {new Date(account.temporaryPasswordExpiresAt).toLocaleString()}.
              </p>
            ) : null}
            <label className="setup-field">
              Temporary password for {account.username}
              <PasswordInput name="password" minLength={12} maxLength={1024} required autoComplete="new-password" />
            </label>
            {account.role === "admin" ? <OwnerConfirmation /> : null}
            {account.role === "listener" && remembered ? (
              <label className="setup-field">
                Your current administrator password
                <PasswordInput name="currentAdminPassword" required autoComplete="current-password" />
              </label>
            ) : null}
          </fieldset>
          <PendingButton
            className="setup-primary"
            type="submit"
            pending={operation === "password"}
            blocked={busy}
            pendingLabel="Resetting password…"
          >{`Reset ${account.username}'s password`}</PendingButton>
        </form>
      </SettingsDisclosure>
      <StepError message={error} />
    </div>
  );
}
