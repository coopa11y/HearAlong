import { useEffect, useRef, useState } from "react";
import type {
  CompanionSyncChoice,
  CompanionSyncPage,
  CompanionSyncProvider,
  CompanionSyncUpdate,
} from "@hearalong/shared";
import { setupApi, SetupRequestError } from "../api/setupApi.js";
import { arrIntegrations } from "./arrConnectionLabels.js";
import { needsSyncProfile, sameChoice } from "./companionSyncChoices.js";

function syncDraft(page?: CompanionSyncPage, draft?: CompanionSyncUpdate) {
  const options = draft?.options ?? page?.options ?? {};
  const changes = arrIntegrations.filter(({ kind }) => !sameChoice(options[kind], page?.options[kind]));
  const conflict = draft && draft.expectedRevision !== page?.revision;
  const invalid = page && changes.filter(({ kind }) => needsSyncProfile(page, kind, options[kind]));
  return { options, changes, conflict, invalid: invalid ?? [] };
}

export function useCompanionSync() {
  const [page, setPage] = useState<CompanionSyncPage>();
  const [draft, setDraft] = useState<CompanionSyncUpdate>();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState<"refresh" | "save" | "load" | undefined>("load");
  const [notice, setNotice] = useState<"refreshed" | "saved">();
  const [error, setError] = useState<string | null>(null);
  const submit = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    void setupApi
      .companionSync(abort.signal)
      .then(
        result => {
          if (!abort.signal.aborted) setPage(result);
        },
        () => {
          if (!abort.signal.aborted) setError("Could not load catalog sync. Refresh sync status to try again.");
        },
      )
      .finally(() => {
        if (!abort.signal.aborted) setBusy(undefined);
      });
    return () => abort.abort();
  }, []);

  const { options, changes, conflict, invalid } = syncDraft(page, draft);
  const saving = busy === "save";
  const blocked = !draft || Boolean(busy || conflict || invalid.length);

  function edit(kind: CompanionSyncProvider, choice: CompanionSyncChoice | undefined) {
    if (!page || busy) return;
    const next = { ...options };
    if (choice) next[kind] = choice;
    else delete next[kind];
    const unchanged = arrIntegrations.every(item => sameChoice(next[item.kind], page.options[item.kind]));
    setDraft(
      unchanged ? undefined : { options: next, expectedRevision: draft ? draft.expectedRevision : page.revision },
    );
    setError(null);
    setNotice(undefined);
  }

  async function refresh() {
    if (busy) return;
    setBusy("refresh");
    setNotice(undefined);
    setError(null);
    try {
      const result = await setupApi.companionSync();
      setPage(result);
      if (!draft || draft.expectedRevision === result.revision) setNotice("refreshed");
    } catch {
      setError("Could not refresh sync status. Check the controller and try again.");
    } finally {
      setBusy(undefined);
    }
  }

  async function save() {
    if (!page || !draft || blocked) return;
    setConfirm(false);
    setBusy("save");
    setNotice(undefined);
    setError(null);
    try {
      const saved = await setupApi.saveCompanionSync(draft);
      setPage({ ...page, ...saved });
      setDraft(undefined);
      if (!page.enabled && !Object.keys(saved.options).length && document.activeElement === submit.current)
        refreshButton.current?.focus();
      setNotice("saved");
    } catch (reason) {
      setError(
        reason instanceof SetupRequestError && reason.status === 409
          ? "Settings or connections changed. Refresh sync status before saving."
          : "Could not save catalog sync. Check the connections and refresh sync status before retrying.",
      );
    } finally {
      setBusy(undefined);
    }
  }

  function reset() {
    setDraft(undefined);
    setError(null);
    setNotice(undefined);
  }

  return {
    page,
    options,
    draft,
    changes,
    invalid,
    conflict,
    busy,
    saving,
    blocked,
    notice,
    error,
    submit,
    refreshButton,
    refresh,
    confirm,
    setConfirm,
    edit,
    save,
    reset,
  };
}
