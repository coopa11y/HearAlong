import { useContext, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { mediaProviderName, type MediaConnectionResult, type MediaProvider, type SetupStatus } from "@hearalong/shared";
import { setupApi, SetupRequestError } from "../api/setupApi.js";
import { useDraftGuard } from "./useDraftGuard.js";
import { SettingsFormContext } from "./SettingsFormContext.js";

export type MediaConnectionProps = {
  initialProvider?: MediaProvider | undefined;
  initialUrl: string;
  initialServerName: string;
  add?: boolean;
  serverId?: string;
  onComplete: (status: SetupStatus, connection: MediaConnectionResult) => void;
};

export function useMediaServerConnection({
  initialUrl,
  initialServerName,
  initialProvider,
  onComplete,
  add = false,
  serverId,
}: MediaConnectionProps) {
  const edits = useDraftGuard();
  const [url, setUrl] = useState(initialUrl);
  const [provider, setProvider] = useState<MediaProvider>(initialProvider ?? "emby");
  const providerName = mediaProviderName(provider);
  const connectionChanged = provider !== (initialProvider ?? "emby") || url.replace(/\/$/, "") !== initialUrl;
  const [apiKey, setApiKey] = useState("");
  const [connection, setConnection] = useState<MediaConnectionResult | null>(
    initialServerName
      ? {
          serverName: initialServerName,
          users: [],
          devices: [],
          libraries: [],
        }
      : null,
  );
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
      const result = await setupApi.emby(
        { url, apiKey, provider, ...(add ? { add } : {}), replacementConfirmation },
        serverId,
      );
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

  return {
    edits,
    settings,
    operation,
    busy,
    saved,
    replaced,
    replacement,
    cancelReplacement: () => setReplacement(undefined),
    commit,
    save,
    draftChanged,
    testConnection,
    resultRef,
    error,
    connection,
    connectionChanged,
    providerName,
    provider,
    setProvider,
    url,
    setUrl,
    apiKey,
    setApiKey,
  };
}
