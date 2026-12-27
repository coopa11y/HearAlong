import { useContext, useId, useState, type FormEvent } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

function UnlockSettings({
  code,
  setCode,
  busy,
  error,
  unlock,
}: {
  code: string;
  setCode: (value: string) => void;
  busy: boolean;
  error: string | null;
  unlock: (event: FormEvent) => Promise<void>;
}) {
  return (
    <form onSubmit={unlock}>
      <h2>Unlock Settings</h2>
      <p className="setup-intro">
        On the server, open the private setup-code file in the HearAlong configuration directory.
      </p>
      <label className="setup-field">
        <span>Setup code</span>
        <input
          readOnly={busy}
          aria-describedby="claim-code-expiry"
          autoComplete="one-time-code"
          value={code}
          onChange={event => setCode(event.target.value)}
          required
        />
      </label>
      <p id="claim-code-expiry">
        The code lasts 30 minutes. If it expires, restart HearAlong and reopen the setup-code file for the new code.
      </p>
      <StepError message={error} />
      <SetupActions primaryLabel="Unlock setup" busy={busy} pendingLabel="Unlocking settings…" />
    </form>
  );
}

export function SecurityStep({
  locked,
  initialOwnerName,
  ownerPasswordConfigured = false,
  onUnlocked,
  onComplete,
}: {
  locked: boolean;
  initialOwnerName: string;
  ownerPasswordConfigured?: boolean;
  onUnlocked: (status: SetupStatus) => void;
  onComplete: (status: SetupStatus) => void;
}) {
  const fields = useId();
  const [code, setCode] = useState("");
  const [ownerName, setOwnerName] = useState(initialOwnerName);
  const [password, setPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const settings = useContext(SettingsFormContext);
  if (settings?.active === false && (password || confirmation || currentPassword)) {
    setPassword("");
    setConfirmation("");
    setCurrentPassword("");
  }

  async function unlock(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      onUnlocked(await setupApi.unlock(code));
      setCode("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The setup code could not be verified.");
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setSaved(false);
    if (password !== confirmation) {
      setError("The passwords do not match.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await setupApi.security(ownerName, password, ownerPasswordConfigured ? currentPassword : undefined);
      setPassword("");
      setConfirmation("");
      setCurrentPassword("");
      setSaved(true);
      onComplete(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Security settings could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  if (locked) return <UnlockSettings code={code} setCode={setCode} busy={busy} error={error} unlock={unlock} />;

  const dirty = ownerName !== initialOwnerName || Boolean(password || currentPassword || confirmation);
  return (
    <form
      data-settings-draft={busy ? "saving" : dirty ? "dirty" : undefined}
      onSubmit={save}
      onChange={() => {
        setSaved(false);
        setError(null);
      }}
    >
      {!settings ? <h2>Secure owner access</h2> : null}
      <p className="setup-intro">
        {ownerPasswordConfigured
          ? "Set the owner account used to change HearAlong’s server configuration. Password fields are cleared when you leave this section."
          : "Create the owner account used to change HearAlong’s server configuration."}
      </p>
      <label className="setup-field">
        <span>Owner name</span>
        <input
          readOnly={busy}
          autoComplete="username"
          value={ownerName}
          onChange={event => setOwnerName(event.target.value)}
          required
        />
      </label>
      {ownerPasswordConfigured ? (
        <label className="setup-field">
          <span>Current owner password</span>
          <input
            readOnly={busy}
            type="password"
            autoComplete="current-password"
            value={currentPassword}
            onChange={event => setCurrentPassword(event.target.value)}
            required
          />
        </label>
      ) : null}
      <div className="setup-field">
        <label htmlFor={`${fields}-password`}>Owner password</label>
        <input
          readOnly={busy}
          id={`${fields}-password`}
          type="password"
          autoComplete="new-password"
          minLength={12}
          aria-describedby={`${fields}-password-hint`}
          value={password}
          onChange={event => setPassword(event.target.value)}
          required
        />
        <small id={`${fields}-password-hint`}>Use at least 12 characters.</small>
      </div>
      <div className="setup-field">
        <label htmlFor={`${fields}-confirmation`}>Confirm password</label>
        <input
          readOnly={busy}
          id={`${fields}-confirmation`}
          type="password"
          autoComplete="new-password"
          minLength={12}
          value={confirmation}
          onChange={event => setConfirmation(event.target.value)}
          required
        />
      </div>
      <StepError message={error} />
      <SetupActions
        busy={busy}
        saved={saved}
        reset={{
          section: "owner security",
          restore: () => {
            setOwnerName(initialOwnerName);
            setCurrentPassword("");
            setPassword("");
            setConfirmation("");
            setError(null);
            setSaved(false);
          },
        }}
      />
    </form>
  );
}
