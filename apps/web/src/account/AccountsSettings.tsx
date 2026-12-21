import { useEffect, useState } from "react";
import { mediaProviderName, type MediaConnectionResult, type ManagedAccount, type MediaProvider, type SetupDraft, type SignedInAccount } from "@hearalong/shared";
import { listenerChoices } from "../setup/accessChoices.js";
import { setupApi } from "../api/setupApi.js";
import { RemovePlaybackAccess } from "../setup/RemovePlaybackAccess.js";
import { RetryRead } from "../setup/RetryRead.js";
import { StepError } from "../setup/SetupShell.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { AccountActions, CreateAccount, RelinkListener } from "./AccountForms.js";

export function AccountsSettings({ account, provider, server, policy }: { policy: SetupDraft["access"]; account: SignedInAccount | undefined; provider?: MediaProvider | undefined; server: string }) {
  const providerName = mediaProviderName(provider);
  const serverLabel = `${server || "Current server"} (${providerName})`;
  const [rows, setRows] = useState<ManagedAccount[] | null>(null);
  const [profiles, setProfiles] = useState<MediaConnectionResult | null>(null);
  const options = profiles ? listenerChoices(profiles, policy) : null;
  const [accountsAttempt, retryAccounts] = useState(0);
  const [profilesAttempt, retryProfiles] = useState(0);
  const [profilesFailed, setProfilesFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string>();
  useEffect(() => {
    let active = true;
    void setupApi.accounts().then((value) => { if (active) setRows(value); }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : "Could not load HearAlong accounts.");
    });
    return () => { active = false; };
  }, [accountsAttempt]);
  useEffect(() => {
    let active = true;
    void setupApi.options().then((value) => { if (active) setProfiles(value); }).catch(() => {
      if (active) setProfilesFailed(true);
    });
    return () => { active = false; };
  }, [profilesAttempt]);
  const profileStatus = <>
    <RetryRead subject="profiles and devices" failed={profilesFailed} loaded={Boolean(options)}
      destination='select[name="playbackGrant"], .settings-disclosure-trigger, [data-add-account], input[name="username"]'
      retry={() => { setProfilesFailed(false); retryProfiles(n => n + 1); }} />
    {profilesFailed ? <StepError message="Could not load media server profiles and devices." />
      : !options ? <p role="status">Loading profiles and devices…</p> : null}
  </>;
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
    if (row.embyUserId) return `Linked profile: ${row.plexProfileName ?? options?.users.find(option => option.id === row.embyUserId)?.name ?? "Unavailable profile"}`;
    const device = options?.devices.find(option => option.id === row.embyDeviceId);
    return device ? `Shared device: ${device.name}${device.listenerEligible ? "" : " (blocked by server policy)"}`
      : "Shared device: unavailable";
  };
  return <>
    <p>HearAlong accounts have their own credentials and settings. Listeners can join approved playback without changing the server or television.</p>
    <StepError message={error} />
    <RetryRead subject="accounts" failed={Boolean(error)} loaded={Boolean(rows)} destination="[data-add-account]"
      retry={() => { setError(null); retryAccounts(n => n + 1); }} />
    {!creating && !selected && rows ? profileStatus : null}
    <p role="status">{selected ? "" : notice || (!rows && !error ? "Loading accounts…" : "")}</p>
    <div className="settings-section-actions"><h3>Existing accounts</h3>
      <button data-add-account type="button" className="setup-secondary" aria-disabled={!rows || undefined}
        onClick={(event) => { if (rows) { event.currentTarget.focus(); setNotice(""); setCreating(true); } }}>Add account</button>
    </div>
    {rows ? <>
      {creating ? <SettingsDialog title="Add account" onClose={() => setCreating(false)}>
        {profileStatus}
        <CreateAccount canCreateAdmin={account?.owner === true} providerName={providerName} serverLabel={serverLabel} options={options} plex={provider === "plex"}
          onCreated={(value) => { save(value, `Created account for ${value.username}.`); setCreating(false); }} />
      </SettingsDialog> : null}
      <ul className="account-records">{rows.map((row) => <li key={row.id}>
        <div><strong>{row.username}</strong></div>
        <span>{row.owner ? "Owner" : row.role === "admin" ? "Administrator" : "Listener"}</span>
        <span>{row.enabled ? "Enabled" : "Disabled"}</span>
        <span>{grantLabel(row)}</span>
        {row.role === "listener" || canChangeAccount(row) ? <button type="button" className="setup-secondary"
          aria-label={`Manage ${row.username}`} onClick={(event) => { event.currentTarget.focus(); setNotice(""); setEditing(row.id); }}>Manage</button> : null}
      </li>)}</ul>
      {selected ? <SettingsDialog title={`Manage ${selected.username}`} onClose={() => { setNotice(""); setEditing(undefined); }}>
        <div onChangeCapture={() => setNotice("")} onSubmitCapture={() => setNotice("")} onClickCapture={() => setNotice("")}>
        {selected.role === "listener" ? <section className="settings-scope">
          <h3>Playback access: {serverLabel}</h3><p>{grantLabel(selected)}</p>
          {profileStatus}
          {options || provider === "plex" ? <RelinkListener account={selected} options={options} providerName={providerName} onChanged={save} plex={provider === "plex"} /> : null}
          <RemovePlaybackAccess listener={selected} providerName={serverLabel} onChanged={save} />
        </section> : null}
        {canChangeAccount(selected) ? <section className="settings-scope">
          <h3>HearAlong account · All servers</h3>
          <p>Changing the account password or status affects all servers.</p>
          <AccountActions account={selected} remembered={account?.rememberedDevice === true} onChanged={save} />
        </section> : null}
        </div>
        <p role="status">{notice}</p>
      </SettingsDialog> : null}
    </> : null}
  </>;
}
