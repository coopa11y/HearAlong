import { useId, useState } from "react";
import type { ArrConnectionEdit, ArrConnectionEdits, ArrConnectionInfo, ArrConnectionTestResult, ArrRole } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { arrConnectionTestLabels, arrRoleLabels, type ArrIntegration } from "./arrConnectionLabels.js";
import { SetupActions } from "./SetupShell.js";
import { PendingButton } from "../components/PendingButton.js";

const roles = Object.keys(arrRoleLabels) as ArrRole[];

function toDraft(connections: ArrConnectionInfo[]): Record<ArrRole, ArrConnectionEdit> {
  return Object.fromEntries(roles.map(role => {
    const current = connections.find(item => item.role === role);
    return [role, { endpoint: current?.endpoint ?? "", libraryRoot: current?.libraryRoot ?? "", key: "" }];
  })) as Record<ArrRole, ArrConnectionEdit>;
}

export function ArrConnectionForm({ integration, connections, busy, canTest, inventoryConflict, onSave, onReset }: {
  integration: ArrIntegration; connections: ArrConnectionInfo[]; busy: boolean; canTest: boolean;
  inventoryConflict: string | null;
  onSave: (values: ArrConnectionEdits, resetInventory: boolean) => Promise<boolean>;
  onReset: () => void;
}) {
  const [edit, setEdit] = useState<ReturnType<typeof toDraft>>();
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<ArrConnectionTestResult>();
  const [testError, setTestError] = useState("");
  const [approvedRevision, setApprovedRevision] = useState<string | null>(null);
  const resetInventory = Boolean(inventoryConflict && inventoryConflict === approvedRevision);
  const draft = edit ?? toDraft(connections);
  const urlHelpId = useId();
  const testHelpId = useId();
  const inventoryHelpId = useId();
  const blocked = busy || testing || saving;

  function clearTest() {
    setTestResult(undefined);
    setTestError("");
  }

  function pairValues() {
    return Object.fromEntries(integration.roles.map(role => [role, draft[role]])) as ArrConnectionEdits;
  }

  async function test() {
    clearTest();
    setTesting(true);
    try { setTestResult(await setupApi.testArrConnections({ kind: integration.kind, roles: pairValues() })); }
    catch (failure) { setTestError(failure instanceof Error ? failure.message : "Could not test the Arr connections."); }
    finally { setTesting(false); }
  }

  function change(role: ArrRole, field: keyof ArrConnectionEdit, value: string) {
    clearTest();
    setApprovedRevision(null);
    setEdit(previous => {
      const current = previous ?? draft;
      return { ...current, [role]: { ...current[role], [field]: value } };
    });
  }

  return <form data-settings-draft={saving ? "saving" : edit || resetInventory ? "dirty" : undefined} onSubmit={(event) => {
    event.preventDefault();
    if (!blocked) {
      clearTest();
      setSaving(true);
      setApprovedRevision(null);
      void onSave(pairValues(), resetInventory).then(queued => {
        // Show only the last verified values while the controller processes the request.
        if (queued) setEdit(undefined);
      }).finally(() => setSaving(false));
    }
  }}>
    <p>Enter the primary and companion connections. Leave an existing key blank to keep it for the same URL.</p>
    <p id={urlHelpId}>Enter a full URL. On a shared Docker network, use the service name and its internal port,
      for example <code>http://radarr:7878</code> or <code>http://sonarr:8989</code>. Each URL must be approved for its role.
      Private HTTP also requires a trusted origin.</p>
    <p id={`${urlHelpId}-root`}>Use the root folder as shown in that Sonarr or Radarr instance, not the HearAlong mount.
      Both instances can show <code>/movies</code> or <code>/tv</code> even when they point to different libraries.</p>
    {integration.roles.map(role => <fieldset key={role} className="path-mappings" disabled={blocked}>
      <legend>{arrRoleLabels[role]}</legend>
      <label className="setup-field">{arrRoleLabels[role]} URL
        <input type="url" required maxLength={512} value={draft[role].endpoint} aria-describedby={urlHelpId}
          onChange={(event) => change(role, "endpoint", event.currentTarget.value)} />
      </label>
      <label className="setup-field">{arrRoleLabels[role]} library root inside this instance
        <input required maxLength={512} value={draft[role].libraryRoot} aria-describedby={`${urlHelpId}-root`}
          onChange={(event) => change(role, "libraryRoot", event.currentTarget.value)} />
      </label>
      <label className="setup-field">{arrRoleLabels[role]} API key
        <input type="password" autoComplete="new-password"
          required={!connections.some(item => item.role === role && item.endpoint === draft[role].endpoint)}
          minLength={16} maxLength={128} value={draft[role].key} onChange={(event) => change(role, "key", event.currentTarget.value)} />
      </label>
      </fieldset>)}
    <div className="connection-check">
      <PendingButton className="setup-secondary" pending={testing} pendingLabel="Testing connections…" blocked={blocked || !canTest}
        aria-describedby={testHelpId} onClick={event => {
          if (!blocked && canTest && event.currentTarget.form?.reportValidity()) void test();
        }}>Test connection</PendingButton>
      <p className="field-hint" id={testHelpId}>{canTest ? "Check both instances without saving or starting searches."
        : "Update the Arr controller to enable connection testing."}</p>
      <div role="status" aria-atomic="true">{testing ? <p>Testing both connections…</p> : null}
        {testError ? <p>{testError}</p> : null}
        {testResult ? <ul>{testResult.results.map(({ role, status }) =>
          <li key={role}>{arrRoleLabels[role]}: {arrConnectionTestLabels[status]}</li>)}</ul> : null}
      </div>
    </div>
    {inventoryConflict ? <fieldset className="path-mappings" disabled={blocked}>
      <legend>Review the previous {integration.name} inventory</legend>
      <p id={inventoryHelpId}>The last verified pair did not match the saved inventory. Check both URLs, roots and keys.
        Leave this off to restore the original pair. Starting fresh clears only {integration.name} findings and scan progress.
        It does not delete files, clear search history or request searches.</p>
      <label><input type="checkbox" checked={resetInventory} aria-describedby={inventoryHelpId}
        onChange={event => setApprovedRevision(event.currentTarget.checked ? inventoryConflict : null)} />
        <span>Start a fresh {integration.name} inventory on save</span></label>
    </fieldset> : null}
    <SetupActions busy={blocked} working={saving} pendingLabel="Sending changes…" reset={{ section: `${integration.name} connections`, restore: () => {
      clearTest();
      setEdit(undefined);
      setApprovedRevision(null);
      onReset();
    } }} />
  </form>;
}
