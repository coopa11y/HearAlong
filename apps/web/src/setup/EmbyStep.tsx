import { useContext, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { isMediaProvider, mediaProviderName, mediaProviders, type MediaConnectionResult, type MediaProvider, type SetupStatus } from "@hearalong/shared";
import { setupApi, SetupRequestError } from "../api/setupApi.js";
import { useDraftGuard } from "./useDraftGuard.js";
import { DraftPrompt, SettingsDialog } from "./SettingsDialog.js";
import { SetupActions, StepError } from "./SetupShell.js";
import { SettingsFormContext } from "./SettingsFormContext.js";
import { PendingButton } from "../components/PendingButton.js";

export function EmbyStep({ initialUrl, initialServerName, initialProvider, onComplete, add = false, serverId }: {
  initialProvider?: MediaProvider | undefined;
  initialUrl: string;
  initialServerName: string;
  add?: boolean;
  serverId?: string;
  onComplete: (status: SetupStatus, connection: MediaConnectionResult) => void;
}) {
  const edits = useDraftGuard();
  const [url, setUrl] = useState(initialUrl);
  const urlHelpId = useId();
  const keyHelpId = useId();
  const replacementWarningId = useId();
  const [provider, setProvider] = useState<MediaProvider>(initialProvider ?? "emby");
  const providerName = mediaProviderName(provider);
  const connectionChanged = provider !== (initialProvider ?? "emby") || url.replace(/\/$/, "") !== initialUrl;
  const [apiKey, setApiKey] = useState("");
  const [connection, setConnection] = useState<MediaConnectionResult | null>(initialServerName ? {
    serverName: initialServerName, users: [], devices: [], libraries: [],
  } : null);
  const [error, setError] = useState<string | null>(null);
  const [operation, setOperation] = useState<"test" | "save">();
  const busy = Boolean(operation);
  const [saved, setSaved] = useState(false);
  const [replaced, setReplaced] = useState(false);
  const [replacement, setReplacement] = useState<{ message: string; confirmation: string }>();
  const draftRevision = useRef(0);
  const revealResult = useRef(false);
  const resultRef = useRef<HTMLDivElement>(null);
  const settings = useContext(SettingsFormContext);
  const active = settings?.active !== false;
  useLayoutEffect(() => {
    if (!active) {
      draftRevision.current++;
      setApiKey("");
      setConnection(null);
      setError(null);
      setReplacement(undefined);
    }
  }, [active]);
  useLayoutEffect(() => {
    if (!revealResult.current || (!error && !connection)) return;
    revealResult.current = false;
    resultRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest", behavior: "instant" });
  }, [connection, error]);

  function draftChanged() {
    draftRevision.current++;
    setSaved(false);
    setReplacement(undefined);
    setConnection(null);
    setError(null);
    revealResult.current = false;
  }

  async function testConnection() {
    if (busy) return;
    const revision = draftRevision.current;
    setOperation("test");
    setError(null);
    setConnection(null);
    try {
      const result = await setupApi.testEmby(url, apiKey, provider, add, serverId);
      if (draftRevision.current === revision) {
        revealResult.current = true;
        setConnection(result);
      }
    } catch (reason) {
      if (draftRevision.current === revision) {
        revealResult.current = true;
        setError(reason instanceof Error ? reason.message : `HearAlong could not connect to ${providerName}.`);
      }
    } finally {
      setOperation(undefined);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const related = event.currentTarget.closest("dialog")?.querySelector<HTMLElement>("[data-server-drafts]") ?? null;
    if (related?.querySelector('[data-settings-draft="saving"]')) edits.guard(related, () => void commit());
    else void commit();
  }

  async function commit(replacementConfirmation?: string) {
    const revision = draftRevision.current;
    setReplacement(undefined);
    setOperation("save");
    setError(null);
    setSaved(false);
    try {
      const result = await setupApi.emby({ url, apiKey, provider, ...(add ? { add } : {}), replacementConfirmation }, serverId);
      setConnection(result.connection);
      setApiKey("");
      setSaved(true);
      setReplaced(Boolean(replacementConfirmation));
      onComplete(result.status, result.connection);
    } catch (reason) {
      if (revision !== draftRevision.current) return;
      if (reason instanceof SetupRequestError && reason.status === 409 && reason.replacementConfirmation) {
        setReplacement({ message: reason.message, confirmation: reason.replacementConfirmation });
        return;
      }
      revealResult.current = true;
      setError(reason instanceof Error ? reason.message : `The ${providerName} connection could not be saved.`);
    } finally {
      setOperation(undefined);
    }
  }

  return (
    <form onSubmit={save} onChange={draftChanged}
      data-settings-draft={operation === "save" ? "saving" : connectionChanged || apiKey ? "dirty" : undefined}>
      <DraftPrompt {...edits} />
      {replacement ? <SettingsDialog title="Replace media server?" descriptionId={replacementWarningId}
        onClose={() => setReplacement(undefined)} closeLabel="Keep editing">
        <p id={replacementWarningId}>{replacement.message}</p>
        <p>Unsaved profile and folder edits will be lost. After setup, relink listeners in Users and access.</p>
        <button type="button" className="setup-primary" onClick={() => void commit(replacement.confirmation)}>Replace connection</button>
      </SettingsDialog> : null}
      {!settings ? <h2>Connect {providerName}</h2> : null}
      <p className="setup-intro">HearAlong uses a dedicated API key to find and control playback.{settings ? " The key field is cleared when you leave this tab." : ""}</p>
      <label className="setup-field"><span>Media server type</span>
        <select value={provider} disabled={operation === "save"} onChange={(event) => {
          const next = event.currentTarget.value;
          if (isMediaProvider(next)) { setProvider(next); setApiKey(""); }
        }}>
          {mediaProviders.map(value => <option key={value} value={value}>{mediaProviderName(value)}</option>)}
        </select>
      </label>
      {initialServerName && connectionChanged ? <p>Changing the server type or address can remove listener access. HearAlong asks before replacing the connection.</p> : null}
      <label className="setup-field"><span>{providerName} server URL</span><input type="url" inputMode="url" value={url}
        aria-describedby={urlHelpId} readOnly={operation === "save"} onChange={(event) => setUrl(event.target.value)} required /></label>
      <p id={urlHelpId} className="field-hint">Use the URL HearAlong can reach, such as <code>http://{provider}:{provider === "plex" ? 32400 : 8096}</code> on a shared Docker network. Allow the exact origin for private HTTP.</p>
      <label className="setup-field"><span>{provider === "plex" ? "Plex server token" : "API key"}</span><input aria-describedby={keyHelpId} type="password" autoComplete="off" value={apiKey}
        readOnly={operation === "save"} onChange={(event) => setApiKey(event.target.value)} required={connectionChanged || !initialServerName} /></label>
      <p id={keyHelpId} className="field-hint">{provider === "plex" ? "Use a token for this Plex Media Server, not your Plex password or a claim code."
        : `Use a dedicated ${providerName} API key.`} Leave blank only to keep the credential for an unchanged server.</p>
      <div className="connection-check">
        <PendingButton className="setup-secondary" pending={operation === "test"} pendingLabel="Testing connection…"
          blocked={busy} onClick={event => {
            if (event.currentTarget.form?.reportValidity()) void testConnection();
          }}>Test connection</PendingButton>
        <div className="connection-result" ref={resultRef}>
          <p className="setup-success" role="status">{connection ?
            `Connected to ${connection.serverName}${url.startsWith("http:") ? " using a trusted, unencrypted HTTP origin." : ""}` : ""}</p>
          <StepError message={error ? `${error} Check the server address, port, and credential, then try again.` : null} />
        </div>
      </div>
      <SetupActions busy={busy} working={operation === "save"} saved={saved} savedMessage={replaced
        ? "Connection replaced. Set up Profiles and devices and Primary media folders, then relink listeners in Users and access."
        : "Changes saved."} />
    </form>
  );
}
