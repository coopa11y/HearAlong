import { useId, useState, type FormEvent } from "react";
import type { SetupStatus } from "@hearalong/shared";
import { setupApi } from "../api/setupApi.js";
import { SetupActions, StepError } from "../setup/SetupShell.js";
export function LibrarySchedule({ initial, onSaved }: { initial: number; onSaved: (status: SetupStatus) => void }) {
  const refreshHint = useId();
  const [interval, setIntervalValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setSaved(false);
    setError(null);
    try {
      onSaved(await setupApi.library(interval));
      setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The library refresh schedule could not be saved.");
    } finally {
      setBusy(false);
    }
  }

  return <form onSubmit={save}>
      <h4>All servers</h4>
      <p className="setup-intro">Choose how often HearAlong refreshes media metadata and companion-track availability.</p>
      <label className="setup-field"><span>Automatic refresh</span><select value={interval} aria-describedby={refreshHint}
        onChange={(event) => { setIntervalValue(Number(event.target.value)); setSaved(false); }}>
        <option value={0}>Off</option><option value={60}>Every hour</option><option value={360}>Every 6 hours</option><option value={720}>Every 12 hours</option><option value={1440}>Daily</option>
      </select></label>
      <p id={refreshHint} className="field-hint">Off stops scheduled refreshes. You can still refresh from Server activity.</p>
      <StepError message={error} />
      <SetupActions busy={busy} saved={saved} savedMessage="Refresh schedule saved for all servers."
        reset={{ section: "the library refresh schedule", restore: () => {
          setIntervalValue(initial); setSaved(false); setError(null);
        } }} />
    </form>;
}
