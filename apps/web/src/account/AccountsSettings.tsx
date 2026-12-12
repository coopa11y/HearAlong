import { useEffect, useState, type FormEvent } from "react";
import { mediaProviderName, type AccountRole, type EmbyConnectionResult, type ManagedAccount, type MediaProvider, type SignedInAccount } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SettingsDisclosure } from "../setup/SettingsDisclosure.js";
import { RemovePlaybackAccess } from "../setup/RemovePlaybackAccess.js";
import { StepError } from "../setup/SetupShell.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { PendingButton } from "../components/PendingButton.js";
import { ListenerAccessFields, type Access } from "./ListenerAccessFields.js";

function problem(reason: unknown): string {
  return reason instanceof Error ? reason.message : "HearAlong could not update the accounts.";
}

const selectedGrant = (access: Access, grant: string, plexChallenge: string | undefined) => access === "device" ? { embyDeviceId: grant }
  : plexChallenge !== undefined ? { plexLinkChallenge: plexChallenge } : { embyUserId: grant };

function OwnerConfirmation() {
  return <label className="setup-field">Current owner password
    <input name="currentOwnerPassword" type="password" maxLength={1024} required autoComplete="current-password" />
  </label>;
}

function takeOwnerPassword(form: HTMLFormElement): string {
  const confirmation = form.elements.namedItem("currentOwnerPassword");
  if (!(confirmation instanceof HTMLInputElement)) return "";
  const value = confirmation.value;
  confirmation.value = "";
  return value;
}

function CreateAccount({ canCreateAdmin, providerName, serverLabel, options, onCreated, plex }: {
  canCreateAdmin: boolean;
  providerName: string;
  serverLabel: string;
  options: EmbyConnectionResult | null;
  plex: boolean;
  onCreated: (value: ManagedAccount) => void;
}) {
  const [role, setRole] = useState<AccountRole>("listener");
  const [access, setAccess] = useState<Access>("profile");
  const [plexChallenge, setPlexChallenge] = useState("");
  const blocked = role === "listener" && (plex && access === "profile" ? !plexChallenge : !options);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const grant = String(fields.get("playbackGrant") ?? "");
    setError(null);
    setBusy(true);
    try {
      const account = await setupApi.createAccount({
        username: String(fields.get("username") ?? ""),
        password: String(fields.get("password") ?? ""),
        role,
        ...(role === "listener" ? selectedGrant(access, grant, plex ? plexChallenge : undefined) : { currentOwnerPassword: takeOwnerPassword(form) }),
      });
      form.reset();
      setRole("listener");
      setAccess("profile");
      onCreated(account);
    } catch (reason) { setError(problem(reason)); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit}>
    <label className="setup-field">New username<input name="username" minLength={2} maxLength={64} required autoComplete="off" /></label>
    <label className="setup-field">New password<input name="password" type="password" minLength={12} maxLength={1024} required autoComplete="new-password" /></label>
    {canCreateAdmin ? <label className="setup-field">Role
      <select value={role} onChange={(event) => { setPlexChallenge(""); setRole(event.target.value === "admin" ? "admin" : "listener"); }}>
        <option value="listener">Listener</option><option value="admin">Administrator</option>
      </select>
    </label> : null}
    {role === "listener" ? <><p>Grant applies to: {serverLabel}</p><ListenerAccessFields access={access}
      onAccess={value => { setPlexChallenge(""); setAccess(value); }} options={options} providerName={providerName} plex={plex} onVerified={setPlexChallenge} /></>
      : <><p>Administrators can change server settings and control playback. Confirm your owner password to create one.</p><OwnerConfirmation /></>}
    <StepError message={error} />
    <PendingButton className="setup-primary" type="submit" pending={busy} blocked={blocked}
      pendingLabel="Creating account…">Create account</PendingButton>
  </form>;
}

function RelinkListener({ account, options, providerName, onChanged, plex }: {
  account: ManagedAccount; options: EmbyConnectionResult | null; providerName: string; plex: boolean;
  onChanged: (row: ManagedAccount, message: string) => void;
}) {
  const [access, setAccess] = useState<Access>(account.embyDeviceId ? "device" : "profile");
  const [plexChallenge, setPlexChallenge] = useState("");
  const [linkVersion, resetLink] = useState(0);
  const blocked = plex && access === "profile" ? !plexChallenge : !options;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || blocked) return;
    const grant = String(new FormData(event.currentTarget).get("playbackGrant") ?? "");
    setBusy(true);
    setError(null);
    try {
      const row = await setupApi.linkListener(account.id, selectedGrant(access, grant, plex ? plexChallenge : undefined));
      onChanged(row, `Linked ${row.username} to ${providerName}. They must sign in again.`);
      setPlexChallenge("");
      resetLink(current => current + 1);
    } catch (reason) { setError(problem(reason)); }
    finally { setBusy(false); }
  }
  return <SettingsDisclosure headingLevel={5} title={`Change playback access for ${account.username}`}>
    <form onSubmit={submit}>
      <ListenerAccessFields access={access} onAccess={value => { setPlexChallenge(""); setAccess(value); }} options={options}
        providerName={providerName} plex={plex} listenerId={account.id} linkVersion={linkVersion} onVerified={setPlexChallenge} />
      <StepError message={error} />
      <PendingButton type="submit" className="setup-primary" pending={busy} blocked={blocked} pendingLabel="Saving listener access…">Save listener access</PendingButton>
    </form>
  </SettingsDisclosure>;
}

function AccountActions({ account, remembered, onChanged }: { account: ManagedAccount; remembered: boolean; onChanged: (account: ManagedAccount, message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function change(value: Parameters<typeof setupApi.changeAccount>[1], done: string) {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try { onChanged(await setupApi.changeAccount(account.id, value), done); return true; }
    catch (reason) { setError(problem(reason)); return false; }
    finally { setBusy(false); }
  }
  async function reset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = String(new FormData(form).get("password") ?? "");
    const adminPassword = form.elements.namedItem("currentAdminPassword") as HTMLInputElement | null;
    const value = account.role === "admin" ? { password, currentOwnerPassword: takeOwnerPassword(form) } :
      { password, ...(adminPassword ? { currentAdminPassword: adminPassword.value } : {}) };
    if (adminPassword) adminPassword.value = "";
    if (await change(value, `Temporary password issued for ${account.username}. It expires in 24 hours.`)) form.reset();
  }
  async function enableAdministrator(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    if (await change({ enabled: true, currentOwnerPassword: takeOwnerPassword(form) }, `${account.username} enabled.`)) form.reset();
  }
  return <>
    {account.role === "admin" && !account.enabled ? <SettingsDisclosure headingLevel={5} title={`Enable ${account.username}`}>
      <form onSubmit={enableAdministrator}>
        <OwnerConfirmation />
        <button type="submit" className="setup-secondary" disabled={busy}>Confirm enabling {account.username}</button>
      </form>
    </SettingsDisclosure> : <button type="button" className="setup-secondary" disabled={busy}
      onClick={() => void change({ enabled: !account.enabled }, `${account.username} ${account.enabled ? "disabled" : "enabled"}.`)}>
      {account.enabled ? "Disable" : "Enable"} {account.username} on all servers
    </button>}
    <SettingsDisclosure headingLevel={5} title={`Reset password for ${account.username} on all servers`}>
      <form onSubmit={reset}>
        <p>Share this temporary password privately. It expires after 24 hours, and {account.username} must change it before using HearAlong.</p>
        {account.temporaryPasswordExpiresAt ? <p>Current temporary password deadline: {new Date(account.temporaryPasswordExpiresAt).toLocaleString()}.</p> : null}
        <label className="setup-field">Temporary password for {account.username}
          <input name="password" type="password" minLength={12} maxLength={1024} required autoComplete="new-password" />
        </label>
        {account.role === "admin" ? <OwnerConfirmation /> : null}
        {account.role === "listener" && remembered ? <label className="setup-field">Your current administrator password
          <input name="currentAdminPassword" type="password" required autoComplete="current-password" />
        </label> : null}
        <button className="setup-primary" type="submit" disabled={busy}>Reset {account.username}'s password</button>
      </form>
    </SettingsDisclosure>
    <StepError message={error} />
  </>;
}

export function AccountsSettings({ account, provider, server }: { account: SignedInAccount | undefined; provider?: MediaProvider | undefined; server: string }) {
  const providerName = mediaProviderName(provider);
  const serverLabel = `${server || "Current server"} (${providerName})`;
  const [rows, setRows] = useState<ManagedAccount[] | null>(null);
  const [options, setOptions] = useState<EmbyConnectionResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string>();
  useEffect(() => {
    let active = true;
    void setupApi.accounts().then((value) => { if (active) setRows(value); }).catch((reason: unknown) => {
      if (active) setError(problem(reason));
    });
    void setupApi.options().then((value) => { if (active) setOptions(value); }).catch(() => {
      if (active) setError("Could not load media server profiles and devices.");
    });
    return () => { active = false; };
  }, []);
  const save = (value: ManagedAccount, message: string) => {
    setRows((current) => current?.some((row) => row.id === value.id)
      ? current.map((row) => row.id === value.id ? value : row)
      : [...(current ?? []), value]);
    setNotice(message);
  };
  const selected = rows?.find(row => row.id === editing);
  const canChangeAccount = (row: ManagedAccount) =>
    !row.owner && row.id !== account?.id && (row.role !== "admin" || account?.owner === true);
  const grantLabel = (row: ManagedAccount) => {
    if (row.role === "admin") return "Administrator access";
    if (row.needsRelink || (!row.embyUserId && !row.embyDeviceId)) return "Not linked to the current media server.";
    if (row.embyUserId) return `Linked profile: ${row.plexProfileName ?? options?.users.find(option => option.id === row.embyUserId)?.name ?? "Linked profile"}`;
    return `Shared device: ${options?.devices.find(option => option.id === row.embyDeviceId)?.name ?? "Linked device"}`;
  };
  return <>
    <p>HearAlong accounts have their own credentials and settings. Listeners can join approved playback without changing the server or television.</p>
    <StepError message={error} />
    <p role="status">{selected ? "" : notice || (!rows && !error ? "Loading accounts…" : "")}</p>
    <div className="settings-section-actions"><h3>Existing accounts</h3>
      <button type="button" className="setup-secondary" aria-disabled={!rows || undefined}
        onClick={(event) => { if (rows) { event.currentTarget.focus(); setCreating(true); } }}>Add account</button>
    </div>
    {rows ? <>
      {creating ? <SettingsDialog title="Add account" onClose={() => setCreating(false)}>
        <CreateAccount canCreateAdmin={account?.owner === true} providerName={providerName} serverLabel={serverLabel} options={options} plex={provider === "plex"}
          onCreated={(value) => { save(value, `Created account for ${value.username}.`); setCreating(false); }} />
      </SettingsDialog> : null}
      <ul className="account-records">{rows.map((row) => <li key={row.id}>
        <div><strong>{row.username}</strong></div>
        <span>{row.owner ? "Owner" : row.role === "admin" ? "Administrator" : "Listener"}</span>
        <span>{row.enabled ? "Enabled" : "Disabled"}</span>
        <span>{grantLabel(row)}</span>
        {row.role === "listener" || canChangeAccount(row) ? <button type="button" className="setup-secondary"
          aria-label={`Manage ${row.username}`} onClick={(event) => { event.currentTarget.focus(); setEditing(row.id); }}>Manage</button> : null}
      </li>)}</ul>
      {selected ? <SettingsDialog title={`Manage ${selected.username}`} onClose={() => setEditing(undefined)}>
        {selected.role === "listener" ? <section className="settings-scope">
          <h3>Playback access: {serverLabel}</h3><p>{grantLabel(selected)}</p>
          {options || provider === "plex" ? <RelinkListener account={selected} options={options} providerName={providerName} onChanged={save} plex={provider === "plex"} /> : null}
          <RemovePlaybackAccess listener={selected} providerName={serverLabel} onChanged={save} />
        </section> : null}
        {canChangeAccount(selected) ? <section className="settings-scope">
          <h3>HearAlong account · All servers</h3>
          <p>Changing the account password or status affects all servers.</p>
          <AccountActions account={selected} remembered={account?.rememberedDevice === true} onChanged={save} />
        </section> : null}
        <p role="status">{notice}</p>
      </SettingsDialog> : null}
    </> : null}
  </>;
}
