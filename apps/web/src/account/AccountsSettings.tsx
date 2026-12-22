import { useState } from "react";
import {
  mediaProviderName,
  providerCapabilities,
  type ManagedAccount,
  type MediaProvider,
  type SetupDraft,
  type SignedInAccount,
} from "@hearalong/shared";
import { useAccountDirectory } from "./useAccountDirectory.js";
import { RemovePlaybackAccess } from "../setup/RemovePlaybackAccess.js";
import { RetryRead } from "../setup/RetryRead.js";
import { StepError } from "../setup/SetupShell.js";
import { SettingsDialog } from "../setup/SettingsDialog.js";
import { AccountActions, CreateAccount, RelinkListener } from "./AccountForms.js";

export function AccountsSettings({
  account,
  provider,
  server,
  policy,
}: {
  policy: SetupDraft["access"];
  account: SignedInAccount | undefined;
  provider?: MediaProvider | undefined;
  server: string;
}) {
  const providerName = mediaProviderName(provider);
  const linkedAccount = providerCapabilities[provider ?? "emby"].listenerProfile === "linked-account";
  const serverLabel = `${server || "Current server"} (${providerName})`;
  const { rows, error, options, profilesFailed, saveRow, grantLabel, reloadAccounts, reloadProfiles } =
    useAccountDirectory(policy);
  const [notice, setNotice] = useState("");
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string>();
  const profileStatus = (
    <>
      <RetryRead
        subject="profiles and devices"
        failed={profilesFailed}
        loaded={Boolean(options)}
        destination='select[name="playbackGrant"], .settings-disclosure-trigger, [data-add-account], input[name="username"]'
        retry={reloadProfiles}
      />
      {profilesFailed ? (
        <StepError message="Could not load media server profiles and devices." />
      ) : !options ? (
        <p role="status">Loading profiles and devices…</p>
      ) : null}
    </>
  );
  const save = (value: ManagedAccount, message: string) => {
    saveRow(value);
    setNotice(message);
  };
  const selected = rows?.find(row => row.id === editing);
  const canChangeAccount = (row: ManagedAccount) =>
    !row.owner && row.id !== account?.id && (row.role !== "admin" || account?.owner === true);
  return (
    <>
      <p>
        HearAlong accounts have their own credentials and settings. Listeners can join approved playback without
        changing the server or television.
      </p>
      <StepError message={error} />
      <RetryRead
        subject="accounts"
        failed={Boolean(error)}
        loaded={Boolean(rows)}
        destination="[data-add-account]"
        retry={reloadAccounts}
      />
      {!creating && !selected && rows ? profileStatus : null}
      <p role="status">{selected ? "" : notice || (!rows && !error ? "Loading accounts…" : "")}</p>
      <div className="settings-section-actions">
        <h3>Existing accounts</h3>
        <button
          data-add-account
          type="button"
          className="setup-secondary"
          aria-disabled={!rows || undefined}
          onClick={event => {
            if (rows) {
              event.currentTarget.focus();
              setNotice("");
              setCreating(true);
            }
          }}
        >
          Add account
        </button>
      </div>
      {rows ? (
        <>
          {creating ? (
            <SettingsDialog title="Add account" onClose={() => setCreating(false)}>
              {profileStatus}
              <CreateAccount
                canCreateAdmin={account?.owner === true}
                providerName={providerName}
                serverLabel={serverLabel}
                options={options}
                plex={linkedAccount}
                onCreated={value => {
                  save(value, `Created account for ${value.username}.`);
                  setCreating(false);
                }}
              />
            </SettingsDialog>
          ) : null}
          <AccountList
            rows={rows}
            grantLabel={grantLabel}
            canChangeAccount={canChangeAccount}
            onManage={id => {
              setNotice("");
              setEditing(id);
            }}
          />
          {selected ? (
            <SettingsDialog
              title={`Manage ${selected.username}`}
              onClose={() => {
                setNotice("");
                setEditing(undefined);
              }}
            >
              <div
                onChangeCapture={() => setNotice("")}
                onSubmitCapture={() => setNotice("")}
                onClickCapture={() => setNotice("")}
              >
                {selected.role === "listener" ? (
                  <section className="settings-scope">
                    <h3>Playback access: {serverLabel}</h3>
                    <p>{grantLabel(selected)}</p>
                    {profileStatus}
                    {options || linkedAccount ? (
                      <RelinkListener
                        account={selected}
                        options={options}
                        providerName={providerName}
                        onChanged={save}
                        plex={linkedAccount}
                      />
                    ) : null}
                    <RemovePlaybackAccess listener={selected} providerName={serverLabel} onChanged={save} />
                  </section>
                ) : null}
                {canChangeAccount(selected) ? (
                  <section className="settings-scope">
                    <h3>HearAlong account · All servers</h3>
                    <p>Changing the account password or status affects all servers.</p>
                    <AccountActions
                      account={selected}
                      remembered={account?.rememberedDevice === true}
                      onChanged={save}
                    />
                  </section>
                ) : null}
              </div>
              <p role="status">{notice}</p>
            </SettingsDialog>
          ) : null}
        </>
      ) : null}
    </>
  );
}

function AccountList({
  rows,
  grantLabel,
  canChangeAccount,
  onManage,
}: {
  rows: ManagedAccount[];
  grantLabel: (row: ManagedAccount) => string;
  canChangeAccount: (row: ManagedAccount) => boolean;
  onManage: (id: string) => void;
}) {
  return (
    <ul className="account-records">
      {rows.map(row => (
        <li key={row.id}>
          <div>
            <strong>{row.username}</strong>
          </div>
          <span>{row.owner ? "Owner" : row.role === "admin" ? "Administrator" : "Listener"}</span>
          <span>{row.enabled ? "Enabled" : "Disabled"}</span>
          <span>{grantLabel(row)}</span>
          {row.role === "listener" || canChangeAccount(row) ? (
            <button
              type="button"
              className="setup-secondary"
              aria-label={`Manage ${row.username}`}
              onClick={event => {
                event.currentTarget.focus();
                onManage(row.id);
              }}
            >
              Manage
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
