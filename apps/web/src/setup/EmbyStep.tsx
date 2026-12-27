import { useId } from "react";
import { isMediaProvider, mediaProviderName, mediaProviders, providerCapabilities } from "@hearalong/shared";
import { useMediaServerConnection, type MediaConnectionProps } from "./useMediaServerConnection.js";
import { DraftPrompt, SettingsDialog } from "./SettingsDialog.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";

function MediaServerFields({
  editor,
  initialServerName,
}: {
  editor: ReturnType<typeof useMediaServerConnection>;
  initialServerName: string;
}) {
  const { provider, providerName, setProvider, url, setUrl, apiKey, setApiKey, connectionChanged, operation } = editor;
  const { credential, defaultHttpPort } = providerCapabilities[provider];
  const token = credential === "server-token";
  const urlHelpId = useId();
  const keyHelpId = useId();
  return (
    <>
      <label className="setup-field">
        <span>Media server type</span>
        <select
          value={provider}
          disabled={operation === "save"}
          onChange={event => {
            const next = event.currentTarget.value;
            if (isMediaProvider(next)) {
              setProvider(next);
              setApiKey("");
            }
          }}
        >
          {mediaProviders.map(value => (
            <option key={value} value={value}>
              {mediaProviderName(value)}
            </option>
          ))}
        </select>
      </label>
      {initialServerName && connectionChanged ? (
        <p>
          Changing the server type or address can remove listener access. HearAlong asks before replacing the
          connection.
        </p>
      ) : null}
      <label className="setup-field">
        <span>{providerName} server URL</span>
        <input
          type="url"
          inputMode="url"
          value={url}
          aria-describedby={urlHelpId}
          readOnly={operation === "save"}
          onChange={event => setUrl(event.target.value)}
          required
        />
      </label>
      <p id={urlHelpId} className="field-hint">
        Use the URL HearAlong can reach, such as{" "}
        <code>
          http://{provider}:{defaultHttpPort}
        </code>{" "}
        on a shared Docker network. Allow the exact origin for private HTTP.
      </p>
      <label className="setup-field">
        <span>{token ? `${providerName} server token` : "API key"}</span>
        <input
          aria-describedby={keyHelpId}
          type="password"
          autoComplete="off"
          value={apiKey}
          readOnly={operation === "save"}
          onChange={event => setApiKey(event.target.value)}
          required={connectionChanged || !initialServerName}
        />
      </label>
      <p id={keyHelpId} className="field-hint">
        {token
          ? "Use a token for this Plex Media Server, not your Plex password or a claim code."
          : `Use a dedicated ${providerName} API key.`}{" "}
        Leave blank only to keep the credential for an unchanged server.
      </p>
    </>
  );
}

export function EmbyStep(props: MediaConnectionProps) {
  const editor = useMediaServerConnection(props);
  const {
    edits,
    settings,
    operation,
    busy,
    saved,
    replaced,
    replacement,
    connection,
    connectionChanged,
    providerName,
    apiKey,
    url,
    resultRef,
    error,
  } = editor;
  const replacementWarningId = useId();
  return (
    <form
      onSubmit={editor.save}
      onChange={editor.draftChanged}
      data-settings-draft={operation === "save" ? "saving" : connectionChanged || apiKey ? "dirty" : undefined}
    >
      <DraftPrompt {...edits} />
      {replacement ? (
        <SettingsDialog
          title="Replace media server?"
          descriptionId={replacementWarningId}
          onClose={editor.cancelReplacement}
          closeLabel="Keep editing"
        >
          <p id={replacementWarningId}>{replacement.message}</p>
          <p>Unsaved profile and folder edits will be lost. After setup, relink listeners in Users and access.</p>
          <button type="button" className="setup-primary" onClick={() => void editor.commit(replacement.confirmation)}>
            Replace connection
          </button>
        </SettingsDialog>
      ) : null}
      {!settings ? <h2>Connect {providerName}</h2> : null}
      <p className="setup-intro">
        HearAlong uses this server credential to find and control playback.
        {settings ? " The credential field is cleared when you leave this tab." : ""}
      </p>
      <MediaServerFields editor={editor} initialServerName={props.initialServerName} />
      <div className="connection-check">
        <PendingButton
          className="setup-secondary"
          pending={operation === "test"}
          pendingLabel="Testing connection…"
          blocked={busy}
          onClick={event => {
            if (event.currentTarget.form?.reportValidity()) void editor.testConnection();
          }}
        >
          Test connection
        </PendingButton>
        <div className="connection-result" ref={resultRef}>
          <p className="setup-success" role="status">
            {connection
              ? `Connected to ${connection.serverName}${url.startsWith("http:") ? " using a trusted, unencrypted HTTP origin." : ""}`
              : ""}
          </p>
          <StepError
            message={error ? `${error} Check the server address, port, and credential, then try again.` : null}
          />
        </div>
      </div>
      <SetupActions
        busy={busy}
        working={operation === "save"}
        saved={saved}
        savedMessage={
          replaced
            ? "Connection replaced. Set up Profiles and devices and Primary media folders, then relink listeners in Users and access."
            : "Changes saved."
        }
      />
    </form>
  );
}
