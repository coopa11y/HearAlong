import { useRef, useState } from "react";
import type { ArrConnectionEdits, ArrConnectionSettings } from "@hearalong/shared";
import { AddArrConnectionDialog, ManageArrConnectionDialog } from "./ArrConnectionDialogs.js";
import { ArrConnectionTable } from "./ArrConnectionTable.js";
import { ArrConnectionStatusControls } from "./ArrConnectionStatusControls.js";
import { ConnectionTestBatch } from "./ConnectionTestBatch.js";
import { savedArrConnectionChecks } from "./arrConnectionChecks.js";
import { arrIntegrations, type ArrIntegration } from "./arrConnectionLabels.js";
import { useArrConnectionTransaction } from "./useArrConnectionTransaction.js";

function testUnavailable(settings: ArrConnectionSettings | null | undefined, blocked: boolean) {
  if (!settings?.editable) return "The Arr controller is not available for connection testing.";
  if (!settings.canTest) return "Update the Arr controller to enable connection testing.";
  return blocked ? "Wait for connection changes to finish before testing." : undefined;
}

export function ArrConnections() {
  const transaction = useArrConnectionTransaction();
  const { settings, pending, operation, notice, error, feedback, completion } = transaction;
  const busy = Boolean(operation);
  const [testingAll, setTestingAll] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [draft, setEditor] = useState<{ id: number; integration: ArrIntegration; adding: boolean; expectedRevision: string | null }>();
  const nextEditor = useRef(0);
  const opener = useRef<HTMLButtonElement>(null);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const ownCompletion = completion?.editorId === draft?.id ? completion : undefined;
  const editor = ownCompletion?.removed ? undefined : draft;

  function openEditor(integration: ArrIntegration, adding: boolean) {
    setEditor({ id: ++nextEditor.current, integration, adding, expectedRevision: settings?.lastResult?.revision ?? null });
  }

  async function save(roles: ArrConnectionEdits, removing = false) {
    if (testingAll || !editor) return false;
    return transaction.save({ kind: editor.integration.kind, roles,
      expectedRevision: ownCompletion?.expectedRevision ?? editor.expectedRevision }, { id: editor.id, removing });
  }
  const connections = settings?.connections ?? [];
  const available = arrIntegrations.filter(({ roles }) => !connections.some(({ role }) => roles.some(candidate => candidate === role)));
  const addBlocked = !settings?.editable || busy || testingAll || Boolean(pending);
  const checks = savedArrConnectionChecks(connections);
  const statusControls = <ArrConnectionStatusControls notice={notice} error={error} pending={Boolean(pending)}
    stage={pending?.stage} busy={busy} refreshing={operation === "refresh"} feedback={feedback}
    refreshButton={refreshButton} onRefresh={() => void transaction.refresh()} onCancel={() => {
      refreshButton.current?.focus();
      void transaction.cancel();
    }} />;
  return <section aria-label="Radarr and Sonarr connections">
    {settings ? <p><strong>Arr controller:</strong> {settings.editable ? "Online and accepting connection changes" : "Offline or editing is not configured. New keys cannot be submitted."}</p> : null}
    <p>Radarr and Sonarr are optional. Enable movies, TV, or both. HearAlong playback does not require either.</p>
    {settings === undefined ? <p role="status">Reading controller connections…</p> :
      settings === null ? <p role="alert">Could not read the controller connections.</p> :
      connections.length ? <ArrConnectionTable connections={connections} onManage={(integration, button) => {
        button.focus();
        opener.current = button;
        openEditor(integration, false);
      }} /> : <p>No Arr integrations configured.</p>}
    {settings && available.length ? <button type="button" className="setup-secondary" aria-haspopup="dialog" data-add-arr
      aria-disabled={addBlocked || undefined} onClick={event => {
        if (addBlocked) return;
        event.currentTarget.focus();
        opener.current = event.currentTarget;
        setChoosing(true);
      }}>Add Arr integration</button> : null}
    {checks.length ? <ConnectionTestBatch label="Test all Arr connections" jobs={checks} unavailable={testUnavailable(settings, busy || Boolean(pending))}
      onRunningChange={setTestingAll} /> : null}
    {choosing && settings ? <AddArrConnectionDialog available={available} opener={opener} onClose={() => setChoosing(false)}
      onChoose={integration => {
        setChoosing(false);
        openEditor(integration, true);
      }} /> : null}
    {editor && settings ? <ManageArrConnectionDialog integration={editor.integration} adding={editor.adding}
      settings={settings} opener={opener} busy={busy || testingAll || Boolean(pending)} onClose={() => setEditor(undefined)}
      onSave={save} onReset={() => {
        openEditor(editor.integration, editor.adding);
        transaction.clearMessages();
      }} onRemove={available.includes(editor.integration) ? undefined : () => save({}, true)}>
      {statusControls}
    </ManageArrConnectionDialog> : statusControls}
  </section>;
}
